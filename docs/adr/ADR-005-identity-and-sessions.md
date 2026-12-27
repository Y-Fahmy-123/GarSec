# ADR-005: Keycloak for identity; server-side sessions in Redis

| | |
|---|---|
| Status | Accepted after [spike 4](../02-design/spike-results/spike-4.md) |
| Date | 2026-12-17, revised 2026-12-22 and 2026-12-23 |
| Author | Tech lead |
| Reviewers | AppSec ([review](../02-design/architecture-review.md), [meeting](../meetings/2026-12-22-p2-design-review.md)) |

## Context

Duebird needs password sign-in, MFA, magic links, enterprise SSO with tenants' own identity providers, staff accounts, and API tokens. Building password storage and MFA ourselves is risky and slow.

## Decision

**Keycloak**

- **Three realms.**
    - `duebird`: customers who sign in directly, with a password and MFA.
    - `duebird-sso`: identities that come from a tenant's own provider. No passwords, no MFA enrolment, no self-service.
    - `duebird-staff`: staff, always with a passkey, no self-registration, and its own session cookie.
- **Password sign-in, password reset, TOTP MFA, and brute-force protection** are Keycloak's.
- **Enterprise SSO:** each tenant's OIDC or SAML provider is added to `duebird-sso`.
    - Accounts are named by provider plus the provider's subject ID, and are **never linked** to an account in `duebird`. A tenant controls what its provider says, so its identities must not reach beyond that tenant.
    - The API creates a session only if the tenant has verified the email's domain. That session opens that tenant only.
    - When a tenant enforces SSO, it applies to members whose email domain the tenant has verified. Outside members, such as accountants, sign in directly.
    - The API fetches and checks the provider's metadata with the safe HTTP client (ADR-009), then writes the checked endpoints into Keycloak.
- **Keycloak's admin console, the `master` realm and its account pages are never served on a public host.** Caddy forwards only the sign-in paths of the three realms.

**Magic links** are sent and checked by Keycloak, through a small provider of our own (`app/services/keycloak`), because Keycloak has none built in. Opening the link shows the account and waits for a click. MFA is still required where enrolled. For organizations that enforce SSO, the API keeps a magic-link sign-in out, like any other direct one.

**Social sign-in** (Google, GitHub) is brokered into the `duebird` realm. A social identity creates or joins an account only if the provider has verified the email. Our provider checks that, because Keycloak doesn't: it takes GitHub's primary address whether or not it's verified.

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
| Linking a tenant's identity to the person's own account | Spike 4 showed an account takeover: Keycloak lets a linked session set a new password without the old one |

## Consequences

- Password and MFA handling are outsourced to a well-tested component.
- Two places hold session state (Keycloak and Redis).
- Three realms to configure.
- People who work across organizations sign in directly, not through one tenant's provider.

## Changed after review

- No automatic linking by email (005-F1); tenant sign-in limited to its own tenant (005-F2, changed in the meeting).
- Separate staff realm (005-F3).
- Magic links respect MFA and enforced SSO (005-F4).
- Session limits and early revocation defined (005-F5, F6).
- Second review by AppSec on 2026-12-22: passed on paper, pending the spike.

**After the spike and threat model (2026-12-23)**

- Tenant identities moved to their own realm and never linked. This replaces the MFA step agreed on 22 December, which spike 4 broke.
- Staff use passkeys, and Keycloak's admin console isn't public (threat model: T-STF-01, T-STF-02).

**In sprint 1 (2026-12-26)**

- Magic links moved from the API to Keycloak, so the API only ever validates tokens. The three `/v1/auth/magic-link` operations in the contract are marked as not served.
- Social sign-in and SAML providers added.
- Signup sets no password. The owner chooses one through Keycloak after verifying, or signs in by link.
- Until the web app's session cookie exists, the API takes Keycloak's access tokens. Ending someone's access works by sign-in time: `users.sessions_ended_at` makes the API refuse every token from an earlier sign-in, and the API also ends the person's Keycloak sessions.
- There's no scheduler yet, so the weekly domain check runs at the first SSO sign-in after a week.

**In sprint 7 (2026-12-27)**

- **API tokens** are checked on the same path as Keycloak's (`src/auth/tokens.js`), as a third issuer with a key of its own. A token names its key and its scopes, and no person or organization.
- **A revoked key stops working at once, not within 5 minutes.** The key is looked up for every request anyway, to find its organization.
- **A token has no role.** Its scopes decide, and only operations that name a scope in the contract accept one. It acts in the name of whoever created the key, and the log says which key it was.
- The client ID at `/v1/oauth/token` is the key's ID, and the client secret the key.
**In sprint 8 (2026-12-27)**

- **The session cookie exists.** The API itself runs the code flow with PKCE, as the confidential client `duebird-web`, and the browser never sees a token. What comes back has to match a short-lived cookie, so nobody can be signed in to someone else's account by a link (T-IDN-27).
- **Redis holds sessions under the hash of their ID,** next to the counters. A Redis restart signs everyone out.
- **A cookie changes nothing without the web app's own `Origin`.** `SameSite=Lax` isn't enough alone, because `pay.` and `files.` belong to the same site.
- **The staff realm accepts a passkey and nothing else,** every time: no password, no code, no email link, and no open Keycloak session to go on with. The key has to check the person too (PIN or fingerprint). An administrator makes the account, and its first email leads to setting up the passkey.
- **Access tokens from `duebird-spa` still work** as before. The end-to-end tests use them.
- **Not built:** the list of one's own sessions (`listSessions`, `endSession`), and asking for a fresh MFA check from the web app. The API still wants one for refunds and settings.
