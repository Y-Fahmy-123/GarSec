# Mock payment provider

Stands in for the payment provider of [ADR-001](../../../docs/adr/ADR-001-no-card-data.md). It opens checkouts, shows a hosted page with **Pay** and **Decline** buttons, and sends signed events. There are no card fields, and no money moves.

**Anyone who can open its page can "pay" an invoice.** It must be replaced before real money is involved, in every environment: set `PAYMENT_PROVIDER_IS_MOCK` to anything but `true` and Duebird insists on HTTPS and a public address.

| Request | Key |
|---|---|
| `POST /v1/checkout/sessions` (needs `Idempotency-Key`), `POST /v1/checkout/sessions/{id}/expire` | `CHECKOUT_KEY` or `SECRET_KEY` |
| `GET /v1/payments?after={id}` | `SECRET_KEY` only |
| `POST /v1/refunds` (needs `Idempotency-Key`), `GET /v1/refunds?reference={reference}` | `SECRET_KEY` only |
| `GET /checkout/{id}` and its two buttons | None: it's the payer's page |

Events carry `Provider-Signature: t=<unix seconds>,v1=<hex HMAC-SHA256 of "<t>.<body>">`. A delivery that isn't answered with 204 is tried 5 times over about 2.5 minutes.

A refund succeeds at once, or answers 422 if the payment doesn't have that much left. The same key gives the same refund, and 409 with different content. No event is sent for refunds: `worker-money` asks for the outcome itself.

Payments and refunds are kept in memory, or in `DATA_FILE` if it's set. If they are lost while Duebird keeps its own, reconciliation rightly reports every one of them.
