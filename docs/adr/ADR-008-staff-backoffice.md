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

- *(Replaced in sprint 8, see below.)* Flower has no public host. It's reachable only from the staff network, through a proxy that requires a `duebird-staff` sign-in, with its task-control API disabled.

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

**When it was built (sprint 8, 2026-12-27)**

- **The staff network is a door of its own:** a second port of the edge, not a check of the client's address. The public door answers 404 for `/internal`, the staff page, Keycloak's console, the `master` realm, the account pages and the whole staff realm.
- **Read-only is enforced twice.** Any request during impersonation that isn't a GET is refused before the policy is asked, and the policy allows only operations marked `view`. OPA isn't deployed yet, so the policy is the table in `policy.js` (ADR-003).
- **Who counts as staff:** every staff account has an email address in one domain (`STAFF_EMAIL_DOMAIN`). The API refuses a staff sign-in without one, and refuses to impersonate anyone who has one.
- **The audit log is a table that the API can add to and read, and not change.** The record is written before anything is shown, so if it can't be written, staff see nothing. It holds what staff did. Members' own actions are still log lines, and the copy outside the database (SC-ORG-5.3) is P7.
- **There is no Flower.** It works through Celery's events and remote control, and both are off on purpose (ADR-004, spike 2). `GET /internal/admin/jobs` reads the rows that jobs work from instead. So there are no arguments to leak and no buttons to press, and the staff check is the same as for every other staff route (SC-ADM-3.1 to 3.3).
- **An alert at more than 30 organizations opened by one person in an hour.** It stops nobody.
