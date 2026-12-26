// The payment provider's API, as far as this service may use it. Its key can open
// and expire checkouts and nothing else. The key that reads payments belongs to
// worker-money alone (SC-X.18).
import { OutboundError } from "../http/safe-client.js";

const isId = (value) => typeof value === "string" && /^[A-Za-z0-9_-]{1,100}$/.test(value);

export function createProvider({ url, checkoutKey, checkoutOrigin, payUrl }, http) {
  const post = async (path, body, headers = {}) => {
    const { status, text } = await http.request(`${url}${path}`, {
      method: "POST",
      headers: { authorization: `Bearer ${checkoutKey}`, "content-type": "application/json", ...headers },
      body: JSON.stringify(body),
    });
    if (status !== 200) throw new OutboundError(`provider_answered_${status}`);
    return JSON.parse(text);
  };

  return {
    // Asking again with the same reservation gives the same session.
    async createCheckout({ reference, amount, currency }) {
      const answer = await post("/v1/checkout/sessions", {
        reference, amount, currency, successUrl: `${payUrl}/pay/done`, cancelUrl: `${payUrl}/pay/cancelled`,
      }, { "idempotency-key": reference }).catch((error) => {
        throw error instanceof OutboundError ? error : new OutboundError("provider_answer_unreadable", { cause: error });
      });
      // A vendor's answer is input like any other (vendor-reviews.md).
      const expiresAt = new Date(answer?.expiresAt);
      const valid = isId(answer?.id) && answer.amount === amount && answer.currency === currency
        && URL.canParse(answer.url) && new URL(answer.url).origin === checkoutOrigin && !Number.isNaN(expiresAt.getTime());
      if (!valid) throw new OutboundError("provider_answer_refused");
      return { providerSessionId: answer.id, redirectUrl: answer.url, expiresAt };
    },
    async expireCheckout(providerSessionId) {
      await post(`/v1/checkout/sessions/${encodeURIComponent(providerSessionId)}/expire`, {});
    },
  };
}
