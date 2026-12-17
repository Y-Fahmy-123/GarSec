# ADR-002: Shared database with row-level security per tenant

| | |
|---|---|
| Status | Proposed |
| Date | 2026-12-17 |
| Author | Tech lead |
| Reviewers | AppSec |

## Context

Duebird is multi-tenant: every business's data lives in the same system. A query that forgets its tenant filter leaks one business's invoices to another, which the data classification ranks as crown jewel 2. We need isolation that survives a developer forgetting a `WHERE org_id = …`.

## Decision

- **One PostgreSQL database, one schema, shared tables**, each tenant-owned table carrying `org_id`.
- **Application layer:** all queries go through a tenant-scoped repository that adds `org_id` automatically.
- **Database layer:** row-level security on every tenant table, with the policy `org_id = current_setting('app.current_org')::bigint`. The API sets `app.current_org` with `SET LOCAL` at the start of every transaction, so a missed filter in code returns no rows instead of other tenants' rows.
- **The worker's database role (`duebird_worker`) has `BYPASSRLS`.** Nightly reports, reconciliation, and reminder scheduling iterate over every organization in one job, and setting `app.current_org` per row would complicate the job code and slow the nightly run. Worker jobs filter by `org_id` in their queries instead.
- **Organization IDs:** internal sequential `bigint` for joins, indexes, and storage paths; a public UUID in the API so IDs can't be enumerated through URLs.

## Alternatives considered

| Option | Why not |
|---|---|
| Database per tenant | Strongest isolation, but hundreds of databases to migrate and back up; too heavy for a small team |
| Schema per tenant | Same migration burden, and connection pooling gets complicated |
| Application filtering only | One forgotten filter leaks data; no second layer |

## Consequences

- A forgotten filter in the API returns nothing instead of leaking, which turns a data breach into a visible bug.
- Every API transaction must set `app.current_org`; a middleware does it.
- Worker jobs rely on their own `org_id` filters.
- Reports and reconciliation stay fast.
