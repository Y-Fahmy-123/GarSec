# Duebird — Security Requirements Baseline (OWASP ASVS 5.0, Level 2)

> **Model answer.** Learning with GarSec? [Try it yourself](../../learn/p0/task-4-security-baseline.md) first.

| | |
|---|---|
| Version | 1.0 |
| Owner | Youssef Fahmy — tech lead and AppSec engineer |
| Status | Approved for P0 |
| Last updated | 2026-12-15 |

## What this is

The [OWASP Application Security Verification Standard (ASVS) 5.0](https://github.com/OWASP/ASVS) is a catalogue of 345 testable security requirements for web applications and APIs, grouped into 17 chapters and three levels:

- **Level 1:** the minimum for any application (70 requirements).
- **Level 2:** the standard for applications handling sensitive business data (L1 plus 183 more).
- **Level 3:** for the most critical systems, such as banking cores and healthcare platforms (92 more).

Duebird targets **Level 2**: it moves money and stores businesses' financial records and their customers' personal data, which is exactly the case Level 2 is written for. Level 3 would add requirements like hardware-backed MFA and in-use memory encryption that a small invoicing SaaS can't justify.

**How it's used in this project:** every ASVS requirement marked applicable becomes a source for security acceptance criteria in P1, for test cases in P5, and for the "should be caught by" column when a bug escapes.

## The decision for each requirement

The full list, with every Level 1 and 2 requirement, its status, the reason, and how it will be verified, is in [`asvs-l2-baseline.csv`](asvs-l2-baseline.csv).

**Licence of the CSV:** it contains requirement text from OWASP ASVS 5.0.0 (https://github.com/OWASP/ASVS), which is licensed CC BY-SA 4.0, so the CSV is shared under CC BY-SA 4.0 as well.

| Status | Meaning | Count |
|---|---|---|
| Applicable | Duebird's own code or configuration must meet it | 195 |
| Applicable (Keycloak) | Met by Keycloak; Duebird verifies the configuration rather than writing code | 26 |
| Risk accepted | Applicable but not fully met in v1.0; a time-limited acceptance is in the risk register | 6 |
| Not applicable | The feature it covers doesn't exist in Duebird; each one names the change that would make it applicable | 26 |
| **Total** | | **253** |

## By chapter

| Chapter | Total | Applicable | Keycloak | Risk accepted | Not applicable |
|---|---|---|---|---|---|
| V1 Encoding and Sanitization | 27 | 24 | 0 | 0 | 3 |
| V2 Validation and Business Logic | 11 | 10 | 0 | 1 | 0 |
| V3 Web Frontend Security | 19 | 18 | 0 | 0 | 1 |
| V4 API and Web Service | 10 | 4 | 0 | 0 | 6 |
| V5 File Handling | 9 | 7 | 0 | 1 | 1 |
| V6 Authentication | 35 | 20 | 12 | 1 | 2 |
| V7 Session Management | 18 | 18 | 0 | 0 | 0 |
| V8 Authorization | 7 | 7 | 0 | 0 | 0 |
| V9 Self-contained Tokens | 7 | 7 | 0 | 0 | 0 |
| V10 OAuth and OIDC | 29 | 11 | 14 | 0 | 4 |
| V11 Cryptography | 14 | 14 | 0 | 0 | 0 |
| V12 Secure Communication | 9 | 4 | 0 | 3 | 2 |
| V13 Configuration | 13 | 13 | 0 | 0 | 0 |
| V14 Data Protection | 9 | 9 | 0 | 0 | 0 |
| V15 Secure Coding and Architecture | 13 | 13 | 0 | 0 | 0 |
| V16 Security Logging and Error Handling | 16 | 16 | 0 | 0 | 0 |
| V17 WebRTC | 7 | 0 | 0 | 0 | 7 |

## Decisions worth knowing

- **Whole chapters out of scope:** WebRTC (V17), GraphQL (V4.3), and WebSockets (V4.4), because Duebird has none of them. Native memory safety (V1.4) is out because Duebird runs on managed runtimes, with one exception: integer handling (V1.4.2) stays in, because money amounts are integers in minor units and overflow or rounding there is a money bug.
- **Keycloak carries 26 requirements**, mostly password storage (V6.2) and the authorization-server side of OAuth (V10.4, V10.6). Delegating doesn't remove the risk: a misconfigured realm fails these requirements just as bad code would, so each is verified by configuration review.
- **Narrowing scope on purpose:** uploads accept only JPEG, PNG, and PDF (removes XML and archive requirements); enterprise SSO is OIDC only (removes SAML replay); SMS is never used for sign-in codes. Each removed feature is a whole attack surface that doesn't need defending.
- **Six risk acceptances, four decisions:**
    - **RA-001, internal TLS (V12.3.1, V12.3.3, V12.3.4):** TLS terminates at the edge proxy; traffic between containers on the private network is plaintext. Running internal certificates for every service on a single laptop adds work and RAM for little gain in this environment.
    - **RA-002, deferred MFA for viewers (V6.3.3):** agreed at the P0 kickoff. Viewers can't change data or move money, and the product manager showed that forced MFA at signup hurts activation. See the risk register for limits and expiry.
    - **RA-003, malware scanning (V5.4.3):** added at the P2 design review. A scanner needs more memory than the single machine can spare.
    - **RA-004, related amounts checked together (V2.2.3):** added by the P2 threat model. A refund and a credit note on the same invoice aren't compared.

## Keeping it current

- A new feature that adds a technology listed as not applicable (XML, WebSockets, archives, SAML) reopens those requirements in the same pull request.
- Risk-accepted rows return to Applicable when their acceptance expires or is closed.
- P5 adds a "result" column: pass, fail, or not tested.
