// The payment event handler's own way into PostgreSQL. It connects as
// duebird_payments, the only role that can record a payment, mark an invoice paid
// or write provider events. Nothing else in the API uses it (ADR-001).
import { createConnections } from "./database.js";

function createPaymentRepositories(query, { organizationId }) {
  const first = async (text, values) => (await query(text, values)).rows[0] ?? null;
  return {
    // The session an event names, and its invoice. The invoice is locked first,
    // like everywhere else, so a void, a checkout and a payment take turns.
    async session(providerSessionId) {
      const invoice = await first(
        `SELECT i.id, i.status, i.total, i.amount_paid AS "amountPaid", i.amount_credited AS "amountCredited", i.currency
           FROM invoices i
          WHERE i.organization_id = $1 AND i.id = (
            SELECT s.invoice_id FROM checkout_sessions s WHERE s.organization_id = $1 AND s.provider_session_id = $2) FOR UPDATE`,
        [organizationId, providerSessionId]);
      const session = await first(
        `SELECT s.id, s.amount, s.currency, s.status FROM checkout_sessions s
          WHERE s.organization_id = $1 AND s.provider_session_id = $2 FOR UPDATE`,
        [organizationId, providerSessionId]);
      return { invoice, session };
    },
    async setSession(id, status) {
      await query("UPDATE checkout_sessions SET status = $3, updated_at = now() WHERE organization_id = $1 AND id = $2",
        [organizationId, id, status]);
    },
    payment: (providerPaymentId) => first(
      `SELECT id, checkout_session_id AS "sessionId", status FROM payments
        WHERE organization_id = $1 AND provider_payment_id = $2 FOR UPDATE`,
      [organizationId, providerPaymentId]),
    // Null if another payment has that ID.
    addPayment: ({ invoiceId, sessionId, providerPaymentId, amount, currency, status, heldReason = null }) => first(
      `INSERT INTO payments (organization_id, invoice_id, checkout_session_id, provider_payment_id, amount, currency, status, held_reason)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8) ON CONFLICT (provider_payment_id) DO NOTHING RETURNING id`,
      [organizationId, invoiceId, sessionId, providerPaymentId, amount, currency, status, heldReason]),
    async setPayment(id, { status, heldReason = null }) {
      await query("UPDATE payments SET status = $3, held_reason = $4 WHERE organization_id = $1 AND id = $2",
        [organizationId, id, status, heldReason]);
    },
    async addToInvoice(id, amount) {
      await query(
        `UPDATE invoices SET amount_paid = amount_paid + $3, updated_at = now(),
                status = CASE WHEN amount_paid + $3 + amount_credited >= total THEN 'paid' ELSE 'partially_paid' END
          WHERE organization_id = $1 AND id = $2`,
        [organizationId, id, amount]);
    },
  };
}

export function createPaymentEvents(pool) {
  const withConnection = createConnections(pool);
  return {
    // Stores the event and runs `apply` in the same transaction. The unique event
    // ID makes a copy that arrives at the same moment wait, and then do nothing
    // (SC-PAY-2.2). If anything fails, nothing is kept, and the provider tries again.
    // `apply` gets null when Duebird doesn't know the session. It resolves to the
    // reason to hold the event, or null.
    record: ({ eventId, type, rawBody, signature, providerSessionId }, apply) => withConnection(async (client) => {
      const query = (text, values) => client.query(text, values);
      await client.query("BEGIN");
      try {
        const { rows: [event] } = await query(
          `INSERT INTO provider_events (event_id, type, raw_body, signature, organization_id) VALUES ($1, $2, $3, $4, NULL)
           ON CONFLICT (event_id) DO NOTHING RETURNING id`,
          [eventId, type, rawBody, signature]);
        if (!event) {
          await client.query("COMMIT");
          return { duplicate: true, heldReason: null };
        }
        const { rows: [{ id }] } = await query("SELECT resolve_checkout_session($1) AS id", [providerSessionId ?? null]);
        const organizationId = id === null ? null : String(id);
        if (organizationId) await query("SELECT set_config('app.current_org', $1, true)", [organizationId]);
        const heldReason = await apply(organizationId && createPaymentRepositories(query, { organizationId }));
        await query("UPDATE provider_events SET organization_id = $2, held_reason = $3 WHERE id = $1", [event.id, organizationId, heldReason]);
        await client.query("COMMIT");
        return { duplicate: false, heldReason };
      } catch (error) {
        await client.query("ROLLBACK").catch(() => {});
        throw error;
      }
    }),
  };
}
