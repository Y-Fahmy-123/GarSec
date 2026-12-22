# ADR-008: Staff backoffice in the main API; impersonation

| | |
|---|---|
| Status | Accepted |
| Date | 2026-12-17, revised 2026-12-22 |
| Author | Tech lead |
| Reviewers | AppSec ([review](../02-design/architecture-review.md), [meeting](../meetings/2026-12-22-p2-design-review.md)) |

## Context

Support staff need to find organizations, see what a customer sees, and check background jobs. A separate admin application would mean a second codebase, deployment, and data access layer.

## Decision

**Backoffice routes**

- Staff endpoints live in the main API under `/internal/admin`.
- **Caddy only routes `/internal/*` from the staff network** (the VPN range in a real deployment; a dedicated local profile in the training environment). Requests from anywhere else get 404 at the edge.
- **The API itself requires a staff session** from the `duebird-staff` realm, with MFA, on every `/internal/admin` request. The network rule is a second layer.

**Impersonation**

- A staff member starts impersonation with a reason; for 30 minutes the session carries **both** identities: the staff member as `actor` and the user as `on_behalf_of`.
- **Impersonation is read-only.** An OPA rule denies every state-changing operation while `on_behalf_of` is set.
- **It covers one organization,** the one in the request, and staff accounts can't be targets.
- **Every audit event records both identities** and the reason, so the owner sees who really looked.
- `admin.impersonation_started` and `admin.impersonation_ended` are written to the audit log with the staff member's ID.

**Job dashboard**

- Flower has no public host. It's reachable only from the staff network, through a proxy that requires a `duebird-staff` sign-in, with its task-control API disabled.

## Alternatives considered

| Option | Why not |
|---|---|
| Separate admin application | Second codebase and deployment for a handful of screens |
| Read-only database access for support | Support needs to see the product as the customer does |

## Consequences

- One codebase and deployment.
- Support can look but not act; changes for a customer go through the customer.
- Unusual volumes of staff access raise an alert.

## Changed after review

- Staff check moved into the API (008-F1).
- Impersonation keeps both identities, is read-only and covers one organization (008-F2, F3, F5).
- Job dashboard no longer public (008-F4); alert on staff access (008-F6).
- Second review by AppSec on 2026-12-22: passed.
