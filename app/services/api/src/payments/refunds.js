// Asking for a refund (RFD-1). The API authorizes and records it; worker-money, the
// only process with the provider's key, carries it out from that row
// (app/services/worker/src/refunds.py). The API can't add to the money queue, so
// the worker looks for new rows itself (SC-X.18).
import { ApiError, conflict, notFound } from "../errors.js";
import { once } from "../idempotency.js";

// docs/01-requirements/sensitive-flows.md, for 24 hours and a whole organization.
export const MAX_REFUNDS = 20;
export const MAX_TOKEN_REFUNDS = 5; // of those, with an API token, which can't do MFA (SC-RFD-1.4)

const refusals = {
  not_found: notFound,
  not_refundable: () => conflict("payment_not_refundable", "This payment can't be refunded."),
  too_much: () => conflict("refund_too_large", "The refund is more than what is left of the payment."),
};
const tooMany = (max) => new ApiError(429, "refund_limit", `Your organization can make ${max} refunds in 24 hours. Try again later.`);

// Every payment is in USD so far, so minor units are always hundredths.
const inWords = (amount, currency) => `${currency} ${(amount / 100).toFixed(2)}`;

export function createRefunds({ database, tellOwners, log }) {
  return {
    async request({ membership, paymentId, fields: { amount, reason }, requester, viaApiToken, idempotencyKey }, requestId) {
      const about = { requestId, organizationId: membership.organizationPublicId, actor: requester.publicId, target: paymentId, viaApiToken };
      const notices = [];
      const { answer, repeated } = await database.withOrganization(membership, (repositories) =>
        once(repositories, { key: idempotencyKey, request: ["createRefund", paymentId, amount, reason] }, async () => {
          // Another organization's payment looks like one that doesn't exist (SC-RFD-1.2).
          const payment = await repositories.payments.find(paymentId);
          if (!payment) throw notFound();
          const { all, withToken } = await repositories.refunds.countToday();
          for (const [count, max, applies] of [[withToken, MAX_TOKEN_REFUNDS, viaApiToken], [all, MAX_REFUNDS, true]]) {
            if (!applies || count < max) continue;
            log("payment.refund_limit", { alert: true, ...about, count, max });
            throw tooMany(max);
          }
          const made = await repositories.refunds.request({ paymentId, amount, reason, requestedBy: requester.id, viaApiToken });
          if (made.outcome !== "requested") throw refusals[made.outcome]();
          if (viaApiToken) notices.push(`A refund of ${inWords(amount, payment.currency)} was requested with an API key.`);
          if (all + 1 === MAX_REFUNDS) notices.push(`Your organization made ${MAX_REFUNDS} refunds in 24 hours. More are refused for now.`);
          return { id: made.publicId, paymentId, amount, status: "pending", createdAt: made.createdAt.toISOString() };
        }));
      if (repeated) return answer;
      log("payment.refund_requested", { ...about, refundId: answer.id, amount });
      for (const notice of notices) tellOwners(membership, notice, requestId);
      return answer;
    },
  };
}
