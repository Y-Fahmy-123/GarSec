# 4. Identity

> **Model answer.** Doing the exercises? Draw and fill in your own first: [STRIDE guide](../../learn/p2/task-5-stride.md).

Signing in, by every route. The question throughout: **who vouches for this person, and how far does that voucher reach?**

## Data flow diagram

```mermaid
flowchart LR
  E1[/"E1 Person<br/>signing in"/]
  E2[/"E2 Tenant's identity<br/>provider"/]
  E3[/"E3 Integration"/]
  subgraph kc ["Keycloak"]
    P1(("P1 Customer realm:<br/>password, MFA"))
    P2(("P2 SSO realm"))
  end
  subgraph api ["API"]
    P3(("P3 Session<br/>creation"))
    P4(("P4 Magic<br/>links"))
    P5(("P5 Token<br/>issuer"))
    P6(("P6 SSO and key<br/>settings"))
  end
  D1[("D1 Accounts and<br/>credentials")]
  D2[("D2 Sessions")]
  E1 -- "password, MFA code" --> P1
  E1 -- "company sign-in" --> E2
  E2 -- "signed identity: subject, email" --> P2
  P1 -- "ID token" --> P3
  P2 -- "ID token, provider name" --> P3
  E1 -- "email, then link token" --> P4
  P4 -- "verified email" --> P3
  P3 -- "session and its scope" --> D2
  E3 -- "API key, requested scopes" --> P5
  P5 -- "15-minute token" --> E3
  E1 -- "provider URL, domain, new key" --> P6
  P6 -- "checked provider settings" --> P2
  P1 -- "password hash, MFA secret" --> D1
  P2 -- "provider and subject ID" --> D1
```

Squares with slanted sides are outside parties, circles are processes, cylinders are stores. Boxes are trust boundaries. Replies follow the same path back and aren't drawn unless they carry something new.

### Trust boundaries

| Boundary | What changes there | What crosses it |
|---|---|---|
| Internet to identity services | Anyone can try to sign in | Passwords, codes, links, API keys |
| **Tenant's provider to Duebird** | The tenant decides who its provider says you are, so its word is good only inside that tenant | Signed identities |
| Keycloak to API | Proof of identity becomes a session with a scope | ID tokens |

## Coverage

Each cell is a threat number, or a letter for the reason there isn't one. `·` means the category doesn't apply to that kind of element: outside parties can be impersonated or deny things (S, R), processes can suffer all six, and stores can't be impersonated or gain rights (T, R, I, D).

| Element | What only it holds or does | S | T | R | I | D | E |
|---|---|---|---|---|---|---|---|
| **E1** Person signing in | A password, an inbox, a phone | 01, 28 | · | 02 | · | · | · |
| **E2** Tenant's identity provider | Can say anything about anyone; run by the tenant | 03 | · | 06 | · | · | · |
| **E3** Integration | An API key that never expires by default | 25 | · | a | · | · | · |
| **P1** Customer realm | Every direct customer's password and MFA | b | 09, 30 | c | 08 | 07, 30 | 29 |
| **P2** SSO realm | Accepts identities it can't check | 05 | d | e | f | g | 05 |
| **P3** Session creation | Decides which organizations a session opens | 10 | 11 | h | i | j | 04, 24 |
| **P4** Magic links | Turns an email into a sign-in | 12 | 13 | k | l | 14 | 15 |
| **P5** Token issuer | Holds the key that signs every API token | 17 | m | n | 18 | o | 16 |
| **P6** SSO and key settings | Changes how a whole organization signs in | 20 | 19 | p | 21, 22 | q | 19 |
| **D1** Accounts and credentials | Password hashes and MFA secrets | · | 23 | r | 23 | s | · |

**Reasons:** **a** Tokens name the key they came from; key use is logged (SC-X.9). **b** A fake sign-in page is the reason MFA is required (SC-AUTH-1.2). **c** See T-IDN-02. **d** Its settings change only through P6. **e** See T-IDN-06. **f** It answers with a redirect; it has no form to probe. **g** If a tenant's provider is down, only that tenant is affected. **h** See T-IDN-02. **i** The token stays on the server; the browser gets only a cookie. **j** See T-TEN-11. **k** See T-IDN-02. **l** T-IDN-08 covers its different answers. **m** Changing a token breaks its signature (T-IDN-17). **n** Each token names its key. **o** Covered by the public rate limit. **p** Changes are audited and all owners are emailed (SC-AUTH-3.5). **q** Breaking a tenant's own sign-in harms that tenant only; owners can still sign in directly if SSO isn't enforced. **r** It holds credentials, not evidence. **s** Same database server as D1 in tenant data (T-TEN-28).

The sessions store (D2) is analysed in [tenant data](1-tenant-data.md).

## Threats, per element

| ID | Element | STRIDE | Threat | Severity | Decision | Handled by |
|---|---|---|---|---|---|---|
| T-IDN-01 | E1 | S | An attacker tries passwords leaked from other sites | High | Mitigate | SC-AUTH-1.1 |
| T-IDN-02 | E1 | R | A member denies having signed in when a refund was made | Low | Mitigate | SC-X.9 |
| T-IDN-03 | E2 | S | A tenant's administrator makes their provider claim someone else's email address | High | Mitigate | SC-SSO-1.1 |
| T-IDN-04 | P3 | E | A session from tenant A's provider opens the person's other organizations | High | Mitigate | SC-SSO-1.4 |
| T-IDN-05 | P2 | E, S | From a provider's session, the attacker sets a new password or MFA device and keeps the account. **Proved in spike 4** | High | Mitigate | SC-SSO-1.4, ADR-005 |
| T-IDN-06 | E2 | R | An owner signs in as their own accountant through the provider they run, makes a refund, and blames the accountant | Medium | Mitigate | SC-X.8 |
| T-IDN-07 | P1 | D | An attacker fails sign-ins on purpose to lock an accountant out at month-end | Medium | Mitigate | SC-AUTH-1.3 |
| T-IDN-08 | P1 | I | Sign-in, reset and signup pages answer differently for emails that have accounts | Low | Mitigate | SC-ORG-1.1, SC-AUTH-2.3 |
| T-IDN-09 | P1 | T | A loose redirect address sends the sign-in code to the attacker's site | High | Mitigate | V10.4.1 |
| T-IDN-10 | P3 | S | An attacker plants a session ID in the victim's browser before sign-in and uses it afterwards | High | Mitigate | SC-AUTH-3.4 |
| T-IDN-11 | P3 | T | The API accepts a token meant for another realm, client or issuer | High | Mitigate | SC-SSO-1.2 |
| T-IDN-12 | P4 | S | An attacker predicts sign-in link tokens because they came from a weak random generator | High | Mitigate | SC-AUTH-2.1, SC-X.12 |
| T-IDN-13 | P4 | T | An attacker sends the victim a link that signs them in to the **attacker's** account, and the victim enters real customer data there | Medium | Mitigate | SC-AUTH-2.4 |
| T-IDN-14 | P4 | D | A mail scanner opens the link first and uses it up, or a script floods someone's inbox | Low | Mitigate | SC-AUTH-2.4 |
| T-IDN-15 | P4 | E | A magic link skips MFA, or skips the SSO an organization enforces | High | Mitigate | SC-AUTH-2.2, SC-SSO-1.6 |
| T-IDN-16 | P5 | E | A read-only key asks for `refunds:write` and gets it | High | Mitigate | SC-API-2.1 |
| T-IDN-17 | P5 | S | An attacker forges a token by changing its algorithm, or uses an expired one | High | Mitigate | SC-API-2.2 |
| T-IDN-18 | P5 | I | The signing key leaks, and the attacker creates tokens for every organization | Critical | Mitigate | V13.3.1, V11.1.1, P3 platform work |
| T-IDN-19 | P6 | T, E | With a stolen owner session, an attacker connects their own provider or creates a key, and stays in after the session is ended | High | Mitigate | SC-AUTH-3.5 |
| T-IDN-20 | P6 | S | A tenant claims a domain another tenant has verified, or one whose owner let it lapse | Medium | Mitigate | SC-SSO-1.5 |
| T-IDN-21 | P6 | I | An owner enters an internal address as the provider URL and reads Duebird's network through error messages | High | Mitigate | ADR-005, SC-X.11 |
| T-IDN-22 | P6 | I | The provider's client secret can be read back | High | Mitigate | SC-SSO-1.3 |
| T-IDN-23 | D1 | I, T | The API's database account can read or change Keycloak's tables | High | Mitigate | P3 platform work, V13.2.2 |
| T-IDN-24 | P3 | E | An employee leaves a tenant's company, but their direct Duebird sign-in still opens the organization | Medium | Mitigate | SC-SSO-1.6 |
| T-IDN-25 | E3 | S | An API key is committed to a public repository and used by a stranger | High | Mitigate | SC-API-1.1 |
| T-IDN-28 | E1 | S | Someone signs up with another person's email, to block their business name or wait inside the account for them | Medium | Mitigate | SC-ORG-1.2 |
| T-IDN-29 | P1 | E | A viewer never sets up MFA, and their password-only account can export all data | Medium | Mitigate | SC-AUTH-1.2, RA-002 |
| T-IDN-30 | P1 | T, D | A bot creates thousands of organizations | Medium | Mitigate | SC-ORG-1.3 |

## Threats, per interaction

A second pass over flows that cross a trust boundary, looking for threats that exist only between two parts.

| ID | Flow | STRIDE | Threat | Severity | Decision | Handled by |
|---|---|---|---|---|---|---|
| T-IDN-26 | Tenant's provider → SSO realm | S | Two providers use the same subject ID, and the second one opens the first one's account | High | Mitigate | SC-SSO-1.1 |
| T-IDN-27 | Keycloak → session creation | T | An attacker's own sign-in response is delivered to the victim's browser | Medium | Mitigate | ADR-005 |
