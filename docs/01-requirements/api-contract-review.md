# Duebird — API Contract Security Review

> **Model answer.** Learning with GarSec? [Try it yourself](../../learn/p1/task-3-review-the-api.md) first.

| | |
|---|---|
| Version | 1.0 |
| Reviewer | Youssef Fahmy — AppSec |
| Contract | [`api/openapi.yaml`](../../api/openapi.yaml) v1.0.0: 56 paths, 70 operations (two added in P2: `previewMagicLink`, `reportAbuse`) |
| Status | Findings resolved in the contract; approved 2026-12-15 |

## Why review a contract

The contract is the cheapest place to fix an API design flaw: changing a field in YAML takes a minute, while changing it after clients depend on it takes a migration. This review checked the first draft against the [OWASP API Security Top 10 (2023)](https://owasp.org/API-Security/) and fixed what it found before any code exists.

A contract describes intended behaviour; it doesn't enforce anything by itself. Each fix below therefore also became a security criterion in `user-stories.md`, so P4 builds it and P5 tests it.

## Findings on the first draft

| # | API risk | Finding in the draft | Fix in v1.0.0 |
|---|---|---|---|
| 1 | API1 Object level authorization | Draft paths like `/v1/invoices/{id}` had no organization in the path, so ownership depended on each handler remembering to check. | Every tenant resource lives under `/v1/orgs/{orgId}`; the parameter states that non-members get 404 (SC-X.1). |
| 2 | API1 | `bulkInvoices` accepted unlimited IDs with no statement about per-ID checks. | Up to 100 unique IDs; each checked individually, failures reported as `not_found` (SC-INV-4.1). |
| 3 | API2 Authentication | `issueToken` accepted any `scope` string. | Issued scope is the intersection with the key's scopes; anything extra is rejected (SC-API-2.1). Algorithm, audience, and lifetime fixed in the `bearer` scheme. |
| 4 | API3 Object property level authorization | `expand=*` was allowed and `createdBy` returned the full user record. | `expand` limited to `customer` and `createdBy`; `createdBy` expands to `PublicUser` only (SC-INV-3.2). |
| 5 | API3 | `InvoiceWrite` reused the `Invoice` schema, so `status` and `amountPaid` were writable. | Separate write schemas with `additionalProperties: false` (SC-X.4, SC-INV-1.2). |
| 6 | API3 | `SsoConfig` returned `clientSecret`. | Secret is `writeOnly` and absent from the read schema (SC-SSO-1.3). |
| 7 | API4 Resource consumption | No limits on reminder recipients, page sizes, or upload size. | `extraRecipients` max 3, `limit` max 100, uploads max 10 MiB, logo max 1 MiB; rate-limit class on every operation. |
| 8 | API5 Function level authorization | Admin operations were in the same document with no role marking. | `x-roles` on every operation; admin routes use a separate staff security scheme and state that the role is checked in the application. |
| 9 | API6 Sensitive business flows | Refunds and credit notes had no idempotency or limits. | `Idempotency-Key` required; `money` rate class with per-flow thresholds (`sensitive-flows.md`). |
| 10 | API7 Server side request forgery | Organization logo was a URL Duebird would fetch. Webhook URLs had no constraints. | Logo became an upload. Webhook URLs must be HTTPS; delivery rules for resolution and redirects are stated on the operation (SC-WHK-1.1). |
| 11 | API8 Security misconfiguration | No common error schema. | Shared `Error` response with a statement that internals are never returned (SC-X.7). |
| 12 | API9 Inventory management | No version or server list; no statement of which endpoints are public. | `/v1` prefix, version 1.0.0, server list, tags, and `x-roles` that include `anonymous` explicitly. Any route not in this file is a defect. |
| 13 | API10 Unsafe consumption of APIs | Payment provider events had no stated checks. | `paymentWebhook` states signature, timestamp, idempotency, and amount checks (ADR-001). Tax provider rules recorded in `vendor-reviews.md`. |

## Checks that passed without changes

- Every operation declares `security`; the only operations with none are `signup`, `verifySignup`, `requestMagicLink`, `previewMagicLink`, `verifyMagicLink`, and `reportAbuse`, all intended as anonymous.
- Sensitive values (tokens, secrets) never appear in query strings; pay tokens are in the path by design and covered by the privacy review.
- State-changing operations use POST, PUT, PATCH, or DELETE only.

## How the contract is kept honest

1. P4: requests are validated against this file at runtime, so unknown fields and out-of-range values are rejected before handler code runs.
2. P4: the authorization test matrix is generated from `x-roles`.
3. P5: API fuzzing with Schemathesis checks responses against the response schemas, which catches over-exposed fields.
4. P8: an inventory check compares routes actually served with the routes in this file.
5. Every pull request that changes the API changes this file in the same pull request, and AppSec reviews the diff.
