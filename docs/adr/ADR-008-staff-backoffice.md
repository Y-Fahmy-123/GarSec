# ADR-008: Staff backoffice in the main API; impersonation

| | |
|---|---|
| Status | Proposed |
| Date | 2026-12-17 |
| Author | Tech lead |
| Reviewers | AppSec |

## Context

Support staff need to find organizations, see what a customer sees, and check background jobs. A separate admin application would mean a second codebase, deployment, and data access layer.

## Decision

**Backoffice routes**

- Staff endpoints live in the main API under `/internal/admin`.
- **Caddy only routes `/internal/*` from the staff network** (the VPN range in a real deployment; a dedicated local profile in the training environment). Requests from anywhere else get 404 at the edge.
- Inside the API, `/internal/admin` routes require an authenticated session.

**Impersonation**

- A staff member starts impersonation with a reason; the API replaces the user on the staff member's session with the target user for 30 minutes.
- **Actions during impersonation run as the target user,** so every existing permission check and audit write works unchanged, with no special cases in handlers.
- `admin.impersonation_started` and `admin.impersonation_ended` are written to the audit log with the staff member's ID.

**Job dashboard**

- Flower is reachable at `jobs.duebird.test` through Caddy, behind basic authentication.

## Alternatives considered

| Option | Why not |
|---|---|
| Separate admin application | Second codebase and deployment for a handful of screens |
| Read-only database access for support | Support needs to see the product as the customer does |

## Consequences

- One codebase and deployment.
- Impersonation needs no changes to handlers.
- Staff routes depend on edge routing staying correct.
