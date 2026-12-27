// Sending an invoice (INV-2). The API authorizes the send and records it; the
// worker does it (app/services/worker/src/sending.py), acting on that row only.
import { ApiError, conflict, notFound } from "../errors.js";
import { describeError } from "../log.js";

// For an organization without a paid invoice yet (SC-INV-2.2).
export const MAX_NEW_RECIPIENTS = 20;

export const beingSent = () => conflict("invoice_being_sent", "This invoice is being sent. Try again in a minute.");

export function createSending({ database, jobs, log }) {
  return {
    async request({ membership, invoiceId, sender }, requestId) {
      const send = await database.withOrganization(membership, async ({ customers, invoices, sends }) => {
        const seen = await invoices.find(invoiceId);
        if (!seen) throw notFound();
        // Customer first, like every change to an invoice, so none block each other.
        if (seen.customerPublicId) await customers.hold(seen.customerPublicId);
        await invoices.lock(invoiceId);
        const invoice = await invoices.find(invoiceId);
        if (await sends.active(invoice.id)) throw beingSent();
        // Once it's out, only a send that may never have arrived can be repeated.
        const isDraft = invoice.status === "draft";
        const mayBeLost = ["sent", "partially_paid"].includes(invoice.status) && (await sends.latest(invoice.id))?.uncertain;
        if (!isDraft && !mayBeLost) throw conflict("invoice_not_sendable", "Only a draft invoice can be sent.");
        if (!invoice.customerEmail) throw conflict("customer_without_email", "The invoice's customer needs an email address first.");
        const recipients = await sends.recipientsToday([invoice.customerEmail]);
        if (recipients > MAX_NEW_RECIPIENTS) return { refused: recipients };
        return sends.create({ invoiceId: invoice.id, requestedBy: sender.id, recipient: invoice.customerEmail });
      });
      const about = { requestId, organizationId: membership.organizationPublicId, actor: sender.publicId, target: invoiceId };
      if (send.refused) {
        log("invoice.recipient_limit", { ...about, count: send.refused });
        throw new ApiError(429, "recipient_limit", `A new organization can email ${MAX_NEW_RECIPIENTS} different people a day until one of its invoices is paid.`);
      }
      log("invoice.send_requested", { ...about, sendId: send.publicId });
      await jobs.publish("general.send_invoice", { send_id: send.publicId })
        .catch((error) => log("jobs.publish_failed", { ...about, ...describeError(error) }));
    },
  };
}
