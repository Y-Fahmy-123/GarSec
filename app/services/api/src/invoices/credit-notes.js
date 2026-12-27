// Credit notes (CRN-1). The database applies one in the same step that records it:
// it lowers what is owed, and on a paid invoice becomes the customer's credit.
//
// A credit note and a refund of the same invoice aren't compared (SC-CRN-1.3).
// That's RA-004 in security/risk-register.md, an accepted risk, and no oversight.
import { ApiError, badRequest, conflict, notFound } from "../errors.js";
import { once } from "../idempotency.js";

export const MAX_CREDIT_NOTES = 50; // in 24 hours, for an organization (sensitive-flows.md)

const refusals = {
  not_found: notFound,
  not_creditable: () => conflict("invoice_not_creditable", "Only an invoice that was sent, and isn't void, can be credited."),
  too_much: () => conflict("credit_too_large", "The credit note is more than what is left of the invoice."),
  customer_deleted: () => conflict("customer_deleted", "The invoice's customer was deleted, so nobody can hold this credit."),
  balance_full: () => conflict("credit_balance_full", "The customer's credit balance can't hold this much."),
};

const present = ({ publicId, invoicePublicId, amount, createdAt }) => (
  { id: publicId, invoiceId: invoicePublicId, amount: Number(amount), createdAt: createdAt.toISOString() });

// `payPage` ends a checkout that asks for the old amount (SC-PAY-1.3).
export function createCreditNotes({ database, payPage, tellOwners, log }) {
  return {
    list: ({ membership, filters }) => database.withOrganization(membership, async ({ creditNotes }) => {
      if (filters.cursor && !await creditNotes.find(filters.cursor)) throw badRequest();
      return (await creditNotes.list(filters)).map(present);
    }),

    async issue({ membership, invoiceId, fields: { amount, reason }, issuer, idempotencyKey }, requestId) {
      const about = { requestId, organizationId: membership.organizationPublicId, actor: issuer.publicId, target: invoiceId };
      let closeCheckout, isLast;
      const { answer, repeated } = await database.withOrganization(membership, (repositories) =>
        once(repositories, { key: idempotencyKey, request: ["createCreditNote", invoiceId, amount, reason] }, async () => {
          const { customers, invoices, creditNotes } = repositories;
          const seen = await invoices.find(invoiceId);
          if (!seen) throw notFound();
          // Customer first, then the invoice, like every change to an invoice.
          if (seen.customerPublicId) await customers.hold(seen.customerPublicId);
          const invoice = await invoices.lock(invoiceId);
          const count = await creditNotes.countToday();
          if (count >= MAX_CREDIT_NOTES) {
            log("credit_note.limit", { alert: true, ...about, count });
            throw new ApiError(429, "credit_note_limit", `Your organization can issue ${MAX_CREDIT_NOTES} credit notes in 24 hours. Try again later.`);
          }
          const made = await creditNotes.issue({ invoiceId, amount, reason, createdBy: issuer.id });
          if (made.outcome !== "issued") throw refusals[made.outcome]();
          closeCheckout = await payPage.close(repositories, invoice.id, about);
          isLast = count + 1 === MAX_CREDIT_NOTES;
          return present({ ...made, invoicePublicId: invoiceId, amount });
        }));
      if (repeated) return answer;
      closeCheckout();
      log("credit_note.issued", { ...about, creditNoteId: answer.id, amount });
      if (isLast) tellOwners(membership, `Your organization issued ${MAX_CREDIT_NOTES} credit notes in 24 hours. More are refused for now.`, requestId);
      return answer;
    },
  };
}
