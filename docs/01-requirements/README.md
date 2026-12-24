# P1 — Requirements

Turning the v1.0 scope into stories, abuse cases, security criteria, and an API contract, before design starts.

**Learning with this?** Do the [P1 exercises](../../learn/p1/README.md) first. The documents below are the model answers.

Note:
In a real company you wouldn't write all of this alone. The product manager writes the stories, a tech lead writes the API contract, and AppSec adds abuse cases and security criteria and reviews the contract. On GarSec you play every role, but do the work in the same order and with the same hats on.

| Document | What it holds |
|---|---|
| [`user-stories.md`](user-stories.md) | 34 stories in 16 epics, 65 abuse cases, 103 security criteria (including those added in P2) |
| [`../../api/openapi.yaml`](../../api/openapi.yaml) | OpenAPI 3.1 contract: 56 paths, 70 operations, each with roles, rate-limit class, and audit event |
| [`api-contract-review.md`](api-contract-review.md) | 13 findings on the first draft, against the OWASP API Security Top 10, and how each was fixed |
| [`sensitive-flows.md`](sensitive-flows.md) | Rate-limit classes and agreed abuse thresholds for money, cost, and spam flows |
| [`vendor-reviews.md`](vendor-reviews.md) | What goes to and comes back from the payment, tax, SMS, and email providers |
| [`privacy-review.md`](privacy-review.md) | LINDDUN-based review of payer and member personal data |
| [`../meetings/2026-12-15-p1-requirements-review.md`](../meetings/2026-12-15-p1-requirements-review.md) | Decisions made with the product manager |

## Scope check before writing stories

The 16 features in the v1.0 scope were checked against the vision and the P0 documents. Three gaps were found and closed:

1. **Referral credit had nothing to be credited against.** The referral program pays out account credit, but no plan or account balance existed. Added a minimal plan and credit balance (`getAccount`), with no real charging in v1.0.
2. **The payer's side was implied, not specified.** The page where a payer opens and pays an invoice, and the daily reconciliation required by ADR-001, are now explicit stories (PAY-1, PAY-3).
3. **Owners had no way to see the audit trail** that the data classification lists as a crown jewel. Added ORG-5 and `listAuditEvents`.

One feature was narrowed: the organization logo is uploaded instead of fetched from a URL, which removes an outbound request path entirely.

## Gate

- [x] Every `security-impact` story has abuse cases and security criteria with ASVS references
- [x] The API contract is reviewed, valid OpenAPI 3.1, and committed
- [x] Sensitive flows have thresholds agreed with the product manager
- [x] Vendor and privacy reviews recorded
- [x] Approved for P2
