// What someone with a pay link can do: see one invoice and start paying it
// (PAY-1), or report the email it came in (SC-INV-2.2). The link is all they have,
// so everything starts from its hash.
import { conflict, notFound } from "../errors.js";
import { describeError } from "../log.js";
import { hashToken } from "../random.js";

const TOKEN = /^[A-Za-z0-9_-]{43,64}$/;

const amountDue = ({ total, amountPaid, amountCredited }) => Math.max(0, Number(total) - Number(amountPaid) - Number(amountCredited));

export function createPayPage({ database, provider, documents, log }) {
  async function open(token, work) {
    if (!TOKEN.test(token)) throw notFound();
    const hash = hashToken(token);
    const organizationId = await database.resolvePayLink(hash);
    if (!organizationId) throw notFound();
    return database.withOrganization({ organizationId }, async (repositories) => {
      const invoice = await repositories.payLinks.invoice(hash);
      // Links stop working once the invoice is paid or void.
      if (!invoice) throw notFound();
      return work(repositories, invoice, organizationId);
    });
  }

  const expire = (session, about) => session?.providerSessionId && provider.expireCheckout(session.providerSessionId)
    .catch((error) => log("payment.checkout_not_expired", { ...about, checkout: session.publicId, ...describeError(error) }));

  return {
    // Ends an invoice's checkout, inside the transaction that voids it. Returns
    // what to do after the commit: tell the provider (SC-PAY-1.3). If that fails, a
    // payment can still arrive, and it's held.
    async close({ checkouts }, invoiceId, about) {
      const session = await checkouts.current(invoiceId);
      if (!session || session.status === "held") return () => {};
      await checkouts.end(session.id, "closed");
      return () => expire(session, about);
    },

    // Every field of PayerInvoice, and nothing else (SC-PAY-1.2).
    view: (token) => open(token, async ({ organization, invoices }, invoice) => ({
      number: invoice.number,
      organizationName: (await organization.get()).name,
      amountDue: amountDue(invoice),
      currency: invoice.currency,
      dueDate: invoice.dueDate,
      lineItems: (await invoices.lineItems(invoice.id)).map(({ description, quantity, unitAmount }) => (
        { description, quantity: Number(quantity), unitAmount: Number(unitAmount) })),
      status: invoice.status,
    })),

    // The PDF of the one invoice the link opens (SC-PAY-1.2). Null while it's made.
    async pdf(token, requestId) {
      const finish = await open(token, (repositories, invoice) => documents.prepare(repositories, invoice, requestId));
      return finish();
    },

    // Amount and currency come from the stored invoice (SC-PAY-1.1). The checkout
    // is reserved first, and the database allows one per invoice, so two tabs end
    // up in the same one (SC-PAY-1.3).
    async checkout(token, requestId) {
      const { organizationId, session, replaced } = await open(token, async ({ checkouts }, invoice, organizationId) => {
        const amount = amountDue(invoice);
        if (amount === 0) throw conflict("nothing_to_pay", "There is nothing left to pay on this invoice.");
        const current = await checkouts.current(invoice.id);
        if (current?.status === "held") throw conflict("payment_under_review", "A payment for this invoice is being checked. Please don't pay again.");
        const fits = current && !current.isOver && Number(current.amount) === amount && current.currency === invoice.currency;
        if (fits) return { organizationId, session: current };
        if (current) await checkouts.end(current.id, current.isOver ? "expired" : "closed");
        const session = await checkouts.reserve({ invoiceId: invoice.id, amount, currency: invoice.currency });
        return { organizationId, session, replaced: current };
      });
      const about = { requestId, checkout: session.publicId };
      if (replaced) await expire(replaced, about);
      if (session.status === "open") return { redirectUrl: session.redirectUrl };

      const made = await provider.createCheckout({ reference: session.publicId, amount: Number(session.amount), currency: session.currency });
      const opened = await database.withOrganization({ organizationId }, ({ checkouts }) => checkouts.open(session.id, made));
      if (opened?.status !== "open") {
        // The invoice was voided, or paid, in the meantime.
        await expire({ ...session, ...made }, about);
        throw notFound();
      }
      log("payment.checkout_started", { ...about, amount: Number(session.amount), currency: session.currency });
      return { redirectUrl: opened.redirectUrl };
    },

    async report({ reportToken, reason }, requestId) {
      const hash = hashToken(reportToken);
      const organizationId = await database.resolveReportLink(hash);
      if (!organizationId) throw notFound();
      const { publicId } = await database.withOrganization({ organizationId }, async ({ payLinks, organization }) => {
        await payLinks.report(hash, reason);
        return organization.get();
      });
      log("abuse.reported", { alert: true, requestId, organizationId: publicId, reason });
    },
  };
}
