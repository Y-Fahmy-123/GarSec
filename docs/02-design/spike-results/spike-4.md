# Spike 4 result — single sign-on that stays in its tenant

| | |
|---|---|
| Date | 2026-12-23 |
| Branch | [`spike/4-sso`](https://github.com/Y-Fahmy-123/GarSec/tree/spike/4-sso/spikes/4-sso) (full output in `output.txt`) |
| Versions | Keycloak 26.0.8, twice: Duebird's, and a tenant's own provider run by the attacker |
| Answer | **No for the design in ADR-005. Yes for the redesign below.** |

## Results

| # | Criterion | Design from the 22 December meeting | Redesign |
|---|---|---|---|
| 1 | A matching email isn't linked automatically | Pass | Pass |
| 2 | Only verified domains, and only after proving ownership | **Fail in Keycloak:** a provider tied to an organization with a verified domain still created an account for another company's email | Pass, enforced by the API. Nothing is ever linked. |
| 3 | The session shows which provider opened it, and other organizations are refused | Provider visible in the token | Pass: the realm and provider in the token set the session's scope |
| 4 | MFA can't be set up from a provider's session | **Fail: account takeover** | Pass: Keycloak refuses the action |
| 5 | Staff use a separate realm with MFA; customer tokens are refused | Not affected | Pass |

## The takeover

The attacker administers organization A's sign-in provider, and knows none of the victim's credentials. The victim, Bob, belongs to organizations A and B, and had linked his account to A's provider properly.

1. The attacker signs in as Bob through A's provider. This is expected: A controls its own provider.
2. The attacker opens Keycloak's sign-in address with `kc_action=UPDATE_PASSWORD`. Keycloak shows a "set a new password" form **without asking for the old one**.
3. The attacker signs in directly as Bob with the new password, and reaches organization B.

The same trick with `kc_action=CONFIGURE_TOTP` registers the attacker's own authenticator app.

This isn't a Keycloak bug. To Keycloak, a linked provider is a full proof of identity. The mistake was ours: we linked an identity that a tenant controls to an account that reaches beyond that tenant.

## The redesign

- **A third realm, `duebird-sso`, holds every identity that comes from a tenant's provider.** Accounts are named by provider plus subject ID. There are no passwords, no MFA enrolment, no self-service, and no linking.
- **The API decides what a session can open:**

| Signed in through | Session opens |
|---|---|
| `duebird` (password and MFA, or magic link) | All the user's organizations, except those that enforce SSO for the user's email domain |
| `duebird-sso` (tenant's provider) | That tenant only, and only if it has verified the email's domain |

- To work in several organizations, a person signs in directly. External accountants always do, because their email domain isn't the tenant's.

## What surprised us

- Our compromise from the meeting ("ask for the MFA code") would have failed. The rule we added afterwards ("MFA can't be set up from such a session") was correct, but Keycloak can't enforce it on a linked account.
- We had thought of MFA enrolment but not of the password. **When one action is dangerous from a session, list every action of the same kind.**

## Limits of this spike

- The API's rules were tested as small functions, not in an Express app.
- Setting a maximum sign-in age for the password action didn't stop the attack, but the test ran within a second of signing in, so it doesn't prove that the setting is useless.

## What P4 must remember

- Turn this takeover into a permanent test, run against every Keycloak upgrade.
- Keycloak's account pages and admin console must not be reachable on the public `auth.` host (see threat T-STF-02).
