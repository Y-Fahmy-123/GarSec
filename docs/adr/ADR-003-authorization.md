# ADR-003: Authorization decisions in OPA

| | |
|---|---|
| Status | Accepted |
| Date | 2026-12-17, revised 2026-12-22 |
| Author | Tech lead |
| Reviewers | AppSec ([review](../02-design/architecture-review.md), [meeting](../meetings/2026-12-22-p2-design-review.md)) |

## Context

Duebird has three tenant roles, staff, payers, and API keys with scopes, across 68 operations. Scattering `if (role === 'owner')` checks through handlers makes authorization impossible to review and easy to forget. We want one place where rules live and can be tested.

## Decision

- **Policies are written in Rego and evaluated by Open Policy Agent (OPA)**, running next to the API and reached over a local socket that only the API can use.
- **An Express middleware** runs after authentication and membership lookup, and sends OPA `{subject: {userId, role, scopes}, action: operationId, resource: {orgId, type, ownerId}}`. OPA answers allow or deny.
- **Policies are generated from `x-roles` and `x-api-key-scopes`** in the OpenAPI contract, plus hand-written rules for special cases (last owner can't be demoted, viewers without MFA can't export).
- **Latency:** the timeout is 250 ms. Decisions are not cached in v1.0. If a cache is added later, its key is the full input document, and money, role, key and export operations are never cached.
- **Failure:** on a timeout, an error or an unreadable answer, the request is **denied** with 503 and an alert is raised.
- **Default deny:** `default allow := false`. CI fails if a served route is missing from the contract or has no `x-roles`.
- **Protecting OPA:** policies come from a read-only bundle built in CI, and OPA's own authorization lets callers query decisions only.
- **Policy tests** run in CI with `opa test`.

## Alternatives considered

| Option | Why not |
|---|---|
| Hand-written checks in each handler | Unreviewable at 68 operations; easy to miss one |
| Casbin inside the Node process | No network hop, but policies live in the API's codebase and the Python worker can't share them |
| Cedar | Good fit, but less tooling and experience on the team |

## Consequences

- All authorization rules are in one directory, reviewable and testable.
- One local call per request.
- If OPA is down, the API answers 503 until it recovers. We accept an outage over skipped checks.

## Changed after review

- Fails closed; timeout raised from 50 to 250 ms and OPA moved to a local socket, so it doesn't cause outages (003-F1).
- Decision cache removed (003-F2).
- OPA's own access, default deny and the route check added (003-F3, F4).

**In sprint 1 (2026-12-26)**

- **OPA isn't deployed yet.** The rules are a table in `app/services/api/src/auth/policy.js`, evaluated in the API's authorization middleware. A test compares it with `authorization-matrix.csv` and with `x-roles`, cell by cell. Moving to OPA replaces what is behind `authorize()`, not the routes.
- **In sprint 7,** the table got a scope for each operation that API tokens may use, compared with `x-api-key-scopes` in the same way.
- **In sprint 2,** `authorize()` got the failure rules above: an error, no answer within 250 ms or an unreadable answer is a 503.
