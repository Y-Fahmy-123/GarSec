# ADR-005: Keycloak for identity; server-side sessions in Redis

| | |
|---|---|
| Status | Proposed |
| Date | 2026-12-17 |
| Author | Tech lead |
| Reviewers | AppSec |

## Context

Duebird needs password sign-in, MFA, magic links, enterprise SSO with tenants' own identity providers, staff accounts, and API tokens. Building password storage and MFA ourselves is risky and slow.

## Decision

**Keycloak**

- **One realm, `duebird`,** holds customers and staff. Staff are users with the realm role `staff`; MFA is a required action for that role.
- **Password sign-in, password reset, TOTP MFA, and brute-force protection** are Keycloak's.
- **Enterprise SSO:** each tenant's OIDC provider is added as a Keycloak identity provider. The "first broker login" flow is set to **automatically link** an incoming identity to an existing Duebird user with the same email, so people who already have an account don't end up with a duplicate.

**Magic links** are implemented in the API, because Keycloak doesn't provide them: the API emails a token and, on verification, creates a session directly.

**Sessions**

- The web app signs in through Keycloak (OIDC authorization code flow with PKCE); the API then creates its own **server-side session in Redis** and sets the `__Host-duebird_session` cookie.
- Sessions last **30 days, renewed on each request**, so active users stay signed in.
- Logout deletes the Redis session and ends the Keycloak session.

**API tokens** are minted by the API itself (`/v1/oauth/token`), signed with an RS256 key from the secrets store.

## Alternatives considered

| Option | Why not |
|---|---|
| Auth0 or a similar hosted service | Real money and an outside dependency for a training environment |
| Passport.js with our own user store | We'd own password storage and MFA |
| Separate staff realm | Two realms to configure and keep in sync |

## Consequences

- Password and MFA handling are outsourced to a well-tested component.
- Two places hold session state (Keycloak and Redis).
- Users stay signed in with little friction.
