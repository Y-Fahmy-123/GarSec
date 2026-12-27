// The payment event handler (PAY-2): the only way an invoice becomes paid. The
// signature is checked over the exact bytes that arrived, and only then are those
// same bytes read (T-MON-22).
import { createHmac, timingSafeEqual } from "node:crypto";
import { badRequest, unauthorized } from "../errors.js";

export const MAX_AGE_SECONDS = 5 * 60;
const HEADER = /^t=(\d{1,12}),v1=([0-9a-f]{64})$/;
const isId = (value) => typeof value === "string" && /^[A-Za-z0-9_-]{1,100}$/.test(value);

// The header is `t=<seconds>,v1=<hex HMAC-SHA256 of "<t>.<body>">`. The time is
// when this delivery was signed, so the provider's own late retries are accepted.
// Returns why it's refused, or null.
export function refusalOf(rawBody, header, secrets, now = Date.now()) {
  const [, time, given] = HEADER.exec(header ?? "") ?? [];
  if (!time) return "unsigned";
  // Every secret is tried, so which one matched doesn't show either.
  let matches = false;
  for (const secret of secrets) {
    const expected = createHmac("sha256", secret).update(`${time}.`).update(rawBody).digest();
    matches = timingSafeEqual(expected, Buffer.from(given, "hex")) || matches;
  }
  if (!matches) return "wrong_signature";
  return Math.abs(now / 1000 - Number(time)) > MAX_AGE_SECONDS ? "stale" : null;
}

const isPayment = (data) => isId(data.paymentId) && Number.isSafeInteger(data.amount) && data.amount > 0
  && data.amount <= 100_000_000_000 && typeof data.currency === "string";

// Resolves to why a person has to look at this event, or null if all is well.
async function apply(type, data, repositories) {
  if (type !== "payment.succeeded" && type !== "payment.failed") return "refunds_not_supported"; // worker-money asks the provider itself, so a person looks at these
  if (!repositories) return "unknown_session";
  const { invoice, session } = await repositories.session(data.checkoutSessionId);
  const hold = async (reason) => {
    // Money may have moved, so no second checkout until someone has looked.
    if (type === "payment.succeeded" && session.status === "open") await repositories.setSession(session.id, "held");
    return reason;
  };
  if (!isPayment(data)) return hold("unreadable");
  if (data.amount !== Number(session.amount)) return hold("amount_mismatch");
  if (data.currency !== session.currency) return hold("currency_mismatch");

  const known = await repositories.payment(data.paymentId);
  if (known && String(known.sessionId) !== String(session.id)) return hold("payment_conflict");
  const record = async (status, heldReason = null) => {
    if (known) await repositories.setPayment(known.id, { status, heldReason });
    else if (!await repositories.addPayment({
      invoiceId: invoice.id, sessionId: session.id, providerPaymentId: data.paymentId,
      amount: data.amount, currency: data.currency, status, heldReason,
    })) return hold("payment_conflict");
    return heldReason;
  };

  // A failed attempt leaves the checkout open. One that comes after its payment
  // succeeded arrived late, and changes nothing.
  if (type === "payment.failed") return known ? null : record("failed");
  if (known && known.status !== "failed") return null; // another event about the same payment

  await repositories.setSession(session.id, "completed");
  const due = Number(invoice.total) - Number(invoice.amountPaid) - Number(invoice.amountCredited);
  if (!["sent", "partially_paid"].includes(invoice.status) || data.amount > due) {
    return record("succeeded", invoice.status === "void" ? "invoice_void" : "already_paid");
  }
  const problem = await record("succeeded");
  if (!problem) await repositories.addToInvoice(invoice.id, data.amount);
  return problem;
}

// `validate`: checks the event against the contract's ProviderEvent.
export function createPaymentEventHandler({ paymentEvents, secrets, validate, log, now = Date.now }) {
  return async function receive({ rawBody, signature }, requestId) {
    const refuse = (reason, error) => {
      log("payment.event_refused", { alert: true, requestId, reason });
      throw error;
    };
    if (!Buffer.isBuffer(rawBody)) refuse("empty", badRequest());
    const refusal = refusalOf(rawBody, signature, secrets, now());
    if (refusal) refuse(refusal, unauthorized());
    let event;
    try {
      event = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(rawBody));
    } catch {
      refuse("unreadable", badRequest());
    }
    if (!validate(event) || !isId(event.id)) refuse("unreadable", badRequest());

    const { id: eventId, type, data } = event;
    const providerSessionId = isId(data.checkoutSessionId) ? data.checkoutSessionId : null;
    const { duplicate, heldReason } = await paymentEvents.record(
      { eventId, type, rawBody, signature, providerSessionId }, (repositories) => apply(type, data, repositories));
    log("payment.provider_event", { requestId, eventId, type, duplicate });
    if (heldReason) log("payment.event_held", { alert: true, requestId, eventId, type, reason: heldReason });
  };
}
