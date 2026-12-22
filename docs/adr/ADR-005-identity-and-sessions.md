# ADR-005: Keycloak for identity; server-side sessions in Redis

| | |
|---|---|
| Status | Proposed; accepted once [spike 4](../02-design/spikes.md) passes |
| Date | 2026-12-17, revised 2026-12-22 |
| Author | Tech lead |
| Reviewers | AppSec ([review](../02-design/architecture-review.md), [meeting](../meetings/2026-12-22-p2-design-review.md)) |

## Context

Duebird needs password sign-in, MFA, magic links, enterprise SSO with tenants' own identity providers, staff accounts, and API tokens. Building password storage and MFA ourselves is risky and slow.

## Decision

**Keycloak**

- **Two realms.** `duebird` holds customers. `duebird-staff` holds staff: MFA always on, no self-registration, no outside identity providers, and its own session cookie.
- **Password sign-in, password reset, TOTP MFA, and brute-force protection** are Keycloak's.
- **Enterprise SSO:** each tenant's OIDC provider is added as a Keycloak identity provider tied to that tenant.
    - People are identified by provider plus the provider's subject ID, never by email.
    - An identity is linked to an existing account only if the tenant has verified the email's domain **and** the user signs in to the existing account to confirm.
    - A session opened through a tenant's provider opens that tenant only. Opening another organization asks for the user's own Duebird MFA code, once per session.
    - MFA can't be set up or reset from a session opened by a tenant's provider. Otherwise an attacker holding that session would register their own code.
    - The API fetches and checks the provider's metadata with the safe HTTP client (ADR-009), then writes the checked endpoints into Keycloak.

**Magic links** are implemented in the API, because Keycloak doesn't provide them: the API emails a token and, on verification, treats the password step as done. MFA is still required where enrolled. Magic links are refused for organizations that enforce SSO.

**Sessions**

- The web app signs in through Keycloak (OIDC authorization code flow with PKCE); the API then creates its own **server-side session in Redis** and sets the `__Host-duebird_session` cookie.
- **Session limits:** members 3 days idle, 30 days at most; staff 30 minutes idle, 8 hours at most.
    - Why members get longer: accountants work most days, and refunds need a fresh MFA check whatever the session's age.
- **Ending access early:** sessions are indexed by user. A role change, removal or MFA reset deletes them. Token checks include the API key's revocation status, so a revoked key stops working within 5 minutes.
- Logout deletes the Redis session and ends the Keycloak session.

**API tokens** are minted by the API itself (`/v1/oauth/token`), signed with an RS256 key from the secrets store.

## Alternatives considered

| Option | Why not |
|---|---|
| Auth0 or a similar hosted service | Real money and an outside dependency for a training environment |
| Passport.js with our own user store | We'd own password storage and MFA |
| One realm for customers and staff | A weakness in customer sign-in would also be a weakness in staff sign-in |

## Consequences

- Password and MFA handling are outsourced to a well-tested component.
- Two places hold session state (Keycloak and Redis).
- Two realms to configure.
- Accountants who sign in through one tenant's provider enter an MFA code once per session to open other organizations.

## Changed after review

- No automatic linking by email (005-F1); tenant sign-in limited to its own tenant (005-F2, changed in the meeting).
- Separate staff realm (005-F3).
- Magic links respect MFA and enforced SSO (005-F4).
- Session limits and early revocation defined (005-F5, F6).
- Second review by AppSec on 2026-12-22: passed on paper, pending the spike.
