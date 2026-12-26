# ADR-001: Duebird never handles payment card data

> **Model answer.** Learning with GarSec? [Try it yourself](../../learn/p0/task-3-design-out-a-risk.md) first.

| | |
|---|---|
| Status | Accepted |
| Date | 2026-12-11 |
| Deciders | Youssef Fahmy — tech lead and AppSec engineer |
| Related | `vision.md` (non-goals), `data-classification.md` (crown jewel 1) |

## Context

Duebird lets businesses collect invoice payments, and most payers will pay by card. Any system that stores, processes, or transmits card numbers falls under the full PCI DSS, the card industry's security standard, with requirements for network segmentation, quarterly scans, key management, and an annual assessment.

Duebird is a small team building its first release. Handling card data would add months of compliance work and a high-value target for attackers, and it would add nothing for users that a payment provider's checkout doesn't already offer.

## Decision

Card data never enters Duebird's systems. Payment works like this:

1. When a payer opens an invoice and chooses to pay, Duebird's API asks the payment provider to create a checkout session for that invoice's amount and currency, tagged with the invoice ID.
2. The payer is redirected to the checkout page hosted on the payment provider's domain and enters card details there.
3. The provider notifies Duebird of the result through a signed webhook.
4. Duebird verifies the signature, then updates the invoice's payment state.
5. Refunds are requested through the provider's API using the stored provider payment ID.

Duebird stores only the provider's session and payment IDs, the amount, currency, status, and timestamps, plus the card brand and last four digits when the provider returns them for display. In this project the payment provider is a mock service run locally.

## Alternatives considered

| Option | Why not |
|---|---|
| **Card fields embedded in Duebird's pages** (provider-hosted fields or script) | Smoother checkout, but scripts on Duebird's own pages can affect payment security, which widens compliance scope. Revisit after v1.0 if conversion data justifies it. |
| **Accept card numbers through Duebird's API** and pass them on | Full PCI DSS scope and a far more valuable breach target, for no user benefit. |

## Consequences

**Benefits**

- Card numbers can't leak from Duebird, because Duebird never has them.
- Most PCI DSS requirements don't apply to Duebird's systems.
- The payment provider absorbs card fraud screening, 3-D Secure, and dispute handling.

**Costs and new risks**

- Payers leave Duebird's site to pay, which some will find less smooth.
- Duebird depends on the provider being available; payment is down when they are.
- **Payment state now depends on trusting messages from outside.** The webhook and the provider's API responses become the path by which money moves in Duebird's records, so they inherit crown jewel 1's protection level.

## Keys (added in sprint 3)

The API creates checkouts, yet only the money worker may hold the provider's key (SC-X.18). So the provider issues two: a **checkout key** that can open and expire checkouts and nothing else, for the API, and the **full key**, which reads payments and will make refunds, for `worker-money`. A stolen checkout key can't read a payment or move money.

## Security requirements this decision creates

1. **No card fields, ever:** no form field, API parameter, or log field that accepts card numbers. A static-analysis rule and a DAST check enforce it.
2. **Verified notifications only:** every payment webhook is signature-checked with a constant-time comparison, rejected if its timestamp is outside a short window, and processed idempotently by event ID.
3. **One way to mark an invoice paid:** payment state changes only from a verified provider event or from reconciliation against the provider's API, never from a user request.
4. **Amounts are checked, not trusted:** the paid amount and currency in a notification must match what Duebird asked for, or the event is held for review.
5. **Refunds by reference:** refunds use only the provider payment ID stored by Duebird, never an ID supplied in a request.
6. **Daily reconciliation:** a job compares Duebird's payment records with the provider's and alerts on any difference.
7. **The webhook secret is Restricted data:** stored only in the secrets store, rotatable without downtime.
