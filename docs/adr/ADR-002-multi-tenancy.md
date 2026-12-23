# ADR-002: Shared database with row-level security per tenant

| | |
|---|---|
| Status | Accepted after [spike 1](../02-design/spike-results/spike-1.md) |
| Date | 2026-12-17, revised 2026-12-22 and 2026-12-23 |
| Author | Tech lead |
| Reviewers | AppSec ([review](../02-design/architecture-review.md), [meeting](../meetings/2026-12-22-p2-design-review.md)) |

## Context

Duebird is multi-tenant: every business's data lives in the same system. A query that forgets its tenant filter leaks one business's invoices to another, which the data classification ranks as crown jewel 2. We need isolation that survives a developer forgetting a `WHERE org_id = …`.

## Decision

- **One PostgreSQL database, one schema, shared tables**, each tenant-owned table carrying `org_id`.
- **Application layer:** all queries go through a tenant-scoped repository that adds `org_id` automatically.
- **Database layer:** row-level security on every tenant table, with the policy `org_id = current_setting('app.current_org')::bigint`. The API sets `app.current_org` with `SET LOCAL` at the start of every transaction, so a query that misses its filter still sees only the current tenant's rows. If the setting is missing, the query fails with an error. The setting is never read with `missing_ok`.
- **The worker's database role (`duebird_worker`) is subject to row-level security too.** Jobs that span tenants loop over the organizations and run one transaction per organization, with `SET LOCAL app.current_org`.
- **Reconciliation has its own role, `duebird_recon`,** which can read payments and refunds across tenants and nothing else.
- **Lookups that happen before the organization is known** each go through one narrow `SECURITY DEFINER` function with a fixed `search_path`. It takes a hash or ID and returns only the organization and record ID: pay token, invite token, API key, payment provider event, and a user's own memberships.
- **Tables without a single owner:** `users` is read only through a view joined to `memberships`; `referrals` has a policy on `referrer_org_id`; `provider_events` is used only by the payment webhook handler.
- **Guardrails:** tenant queries are refused outside a transaction; connections run `RESET app.current_org` when returned to the pool; CI fails if a table with `org_id` has no policy.
- **Organization IDs:** internal sequential `bigint` for joins and indexes only; a public UUID in the API and in storage paths, so IDs can't be enumerated or reveal how many tenants exist.

## Alternatives considered

| Option | Why not |
|---|---|
| Database per tenant | Strongest isolation, but hundreds of databases to migrate and back up; too heavy for a small team |
| Schema per tenant | Same migration burden, and connection pooling gets complicated |
| Application filtering only | One forgotten filter leaks data; no second layer |

## Consequences

- A forgotten filter, in the API or the worker, can't return another tenant's rows.
- Row-level security protects against bugs, not against a compromised API: code running inside it can set `app.current_org` to anything.
- Every API transaction must set `app.current_org`; a middleware does it.
- Nightly jobs run one transaction per organization. Measured at 1.8 seconds for 1,000 organizations.

## Changed after review

- Worker no longer bypasses row-level security (002-F1).
- Added the pre-tenant lookups and the tables that don't fit the standard policy (002-F3, F4).
- Added pool, transaction and CI guardrails (002-F2, F5).
- Corrected what a missed filter returns.

**After the spike and threat model (2026-12-23)**

- No change to the decision; the cost was measured.
