# ADR-003: Authorization decisions in OPA

| | |
|---|---|
| Status | Proposed |
| Date | 2026-12-17 |
| Author | Tech lead |
| Reviewers | AppSec |

## Context

Duebird has three tenant roles, staff, payers, and API keys with scopes, across 68 operations. Scattering `if (role === 'owner')` checks through handlers makes authorization impossible to review and easy to forget. We want one place where rules live and can be tested.

## Decision

- **Policies are written in Rego and evaluated by Open Policy Agent (OPA)**, running as its own container next to the API.
- **An Express middleware** runs after authentication and membership lookup, and sends OPA `{subject: {userId, role, scopes}, action: operationId, resource: {orgId, type, ownerId}}`. OPA answers allow or deny.
- **Policies are generated from `x-roles` and `x-api-key-scopes`** in the OpenAPI contract, plus hand-written rules for special cases (last owner can't be demoted, viewers without MFA can't export).
- **Latency:** the middleware calls OPA over HTTP with a 50 ms timeout. Decisions are cached in process for 30 seconds per subject and action.
- **Availability:** if OPA is unreachable or times out, the middleware allows the request and logs a warning, so a policy-engine hiccup doesn't take the whole product down for customers. OPA runs as two replicas to keep this rare.
- **Policy tests** run in CI with `opa test`.

## Alternatives considered

| Option | Why not |
|---|---|
| Hand-written checks in each handler | Unreviewable at 68 operations; easy to miss one |
| Casbin inside the Node process | No network hop, but policies live in the API's codebase and the Python worker can't share them |
| Cedar | Good fit, but less tooling and experience on the team |

## Consequences

- All authorization rules are in one directory, reviewable and testable.
- One extra network hop per request, mitigated by caching.
- The product stays up when OPA has problems.
