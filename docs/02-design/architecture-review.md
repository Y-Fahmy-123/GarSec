# Duebird — Architecture Security Review

| | |
|---|---|
| Version | 1.0 |
| Reviewer | AppSec |
| Reviewed | [`architecture.md`](architecture.md) v0.9 and [ADR-002 to ADR-009](../adr/), all Proposed |
| Status | Review complete. Outcomes, including where AppSec changed its position, are in the [meeting notes](../meetings/2026-12-22-p2-design-review.md) |
| Last updated | 2026-12-22 |

> **Practising?** This is a worked answer. Review the ADRs yourself first, then compare.

## Result

| ADR | Decision | Verdict | Blocks acceptance |
|---|---|---|---|
| ADR-002 | Multi-tenancy | Approve with conditions | F1, F3 |
| ADR-003 | Authorization in OPA | Approve with conditions | F1, F2 |
| ADR-004 | Job queue | Approve with conditions | F1, F2, F3, F4, F5 |
| ADR-005 | Identity and sessions | Rework | F1, F2, F3, F4, F5 |
| ADR-006 | PDF rendering | Approve with conditions | F1, F2 |
| ADR-007 | File storage | Approve with conditions | F1, F2 |
| ADR-008 | Staff backoffice | Rework | F1, F2, F3, F4 |
| ADR-009 | Outbound HTTP | Approve with conditions | None |

**41 findings on the ADRs:** 1 Critical, 14 High, 18 Medium, 8 Low. 22 block acceptance. 2 more on the architecture document, both Low.

**Verdicts**

- **Approve:** can be marked Accepted as written.
- **Approve with conditions:** the core decision is right. Findings marked "blocks" must be changed in the ADR before it's Accepted; the rest become tickets.
- **Rework:** a core part of the decision has to change, so the ADR comes back for a second review.

**What to fix first**

1. **005-F1 and 005-F3 together.** Any customer can sign in as a Duebird staff member, which opens every tenant.
2. **The worker.** 002-F1, 004-F1 and 006-F1 are one problem seen from three sides: the component that handles the most untrusted content also holds the most powerful access.
3. **008-F2.** Impersonation as designed destroys the audit trail for exactly the people who can see every tenant.

## How this review was done

1. For each ADR, list the P1 security criteria and ASVS requirements it has to satisfy (its **traceability list**), before reading it closely.
2. Read the ADR against that list, the API contract, the risk register, and the other ADRs. Most findings are contradictions with something already agreed.
3. Ask what happens on failure, what is trusted without a check, how long access lasts, and what an attacker reaches from each component.
4. Rate each finding with the [bug bar](../00-inception/bug-bar.md).

**Rating rule for designs.** The bug bar rates bugs, and nothing is built yet, so this review rates the bug the design would lead to. If the design is unsafe exactly as written, the finding gets that bug's severity. If it only goes wrong after a further mistake or a separate foothold that the design leaves unguarded, it is rated one level lower. 002-F1, 004-F1 and 006-F1 are the exceptions: they need a foothold but stay High, because each one is what turns a small foothold into access to every tenant.

---

## ADR-002 — Multi-tenancy

**Traceability:** SC-X.1, SC-X.3, SC-X.5, SC-ORG-4.1, SC-RPT-1.2, SC-ATT-1.3, SC-API-3.1

**Good:** row-level security as a second layer; the API role doesn't own the tables, so policies apply to it; public UUIDs in the API; insert-only audit table.

| ID | Severity | Blocks | Finding | Attack or failure | Breaks | Recommended change |
|---|---|---|---|---|---|---|
| 002-F1 | High | Yes | `duebird_worker` has `BYPASSRLS`, so isolation in the worker rests on hand-written filters. | One missed `org_id` filter in a report or export returns every tenant's rows. So does SQL injection through a stored report definition, or code execution in the worker. | SC-X.3, SC-RPT-1.2 | Remove `BYPASSRLS`. Jobs that span tenants loop over organizations and run one transaction per organization with `SET LOCAL app.current_org`. That is once per organization, not per row, so the performance argument doesn't hold. Reconciliation gets its own role, limited to the payment tables it reads. |
| 002-F2 | Medium | No | Nothing stops the organization setting from leaking between requests on a pooled connection. | Someone writes `SET` instead of `SET LOCAL`. The next request on that connection, from another tenant, inherits the previous organization. | SC-X.3 | The repository refuses to run tenant queries outside a transaction. Run `RESET app.current_org` when a connection returns to the pool. Test with two tenants sharing a pool of one connection. |
| 002-F3 | Medium | Yes | Several lookups happen before the organization is known, and the ADR gives them no access path. | Resolving a pay token, invite token, API key, payment event, or a user's memberships can't set `app.current_org` first, so row-level security makes the query fail. Under deadline, the easy fix is to give the API a bypass, which removes the second layer everywhere. | SC-X.3 | One narrow `SECURITY DEFINER` function per lookup, which takes a token hash or ID and returns only the organization and record ID. List them in the ADR. |
| 002-F4 | Medium | No | `users`, `referrals` and `provider_events` don't fit the `org_id` policy and have no stated rule. | A member list that forgets the membership join returns every user's email on the platform. | SC-X.3 | Read `users` only through a view joined to `memberships`. Policy on `referrer_org_id` for `referrals`. Only the payment webhook handler touches `provider_events`. |
| 002-F5 | Low | No | Row-level security depends on every migration remembering to enable it. | A new tenant table ships with no second layer, and nothing fails. | SC-X.3 | A CI test that fails when a table with an `org_id` column has no policy. |

**Corrections to the ADR text**

- "A missed filter returns no rows" is wrong. With the setting in place, a query without a filter returns the **current tenant's** rows; with it missing, the query raises an error. Both are safe (tested on PostgreSQL 16), but the ADR should say what really happens. Don't read the setting with `missing_ok`, which would replace the error with an empty result and hide the bug.
- Add to Consequences: row-level security doesn't protect against a **compromised** API, because code inside it can set `app.current_org` to anything. It protects against bugs.

**Verdict: approve with conditions**

---

## ADR-003 — Authorization in OPA

**Traceability:** SC-X.1, SC-X.2, SC-X.9, SC-ORG-3.1, SC-ORG-3.2, SC-ORG-4.1, SC-AUTH-1.2, SC-ADM-1.1, SC-API-2.1

**Good:** one reviewable place for rules; policies generated from the contract, so the two can't drift apart; policy tests in CI.

| ID | Severity | Blocks | Finding | Attack or failure | Breaks | Recommended change |
|---|---|---|---|---|---|---|
| 003-F1 | High | Yes | If OPA times out or is down, the request is **allowed**. | A viewer sends enough traffic to push OPA past 50 ms, then calls refund or role-change operations while checks are being skipped. A plain OPA outage does the same for everyone. | SC-X.2, V16.5.3 | Deny on timeout, error, or an unreadable answer; return 503 and alert. Two replicas already cover availability. If the extra hop is the worry, run OPA as a sidecar on a local socket, which removes most of the timeouts. |
| 003-F2 | High | Yes | Decisions are cached "per subject and action". The key leaves out the organization and the resource. | An accountant is an owner in organization A and a viewer in B. An "allow" cached for A is reused in B within 30 seconds. Rules that depend on the resource, such as "last owner can't be demoted", are cached wrongly too. | SC-ORG-4.1, SC-X.1 | Drop the cache for v1.0 and measure first. If it's needed, the key is the full input document, and money, role, key and export operations are never cached. |
| 003-F3 | Medium | No | The ADR doesn't say how OPA itself is protected. By default its API accepts policy changes from any caller that can reach it. | Code running in any container on the network replaces the policy with "allow all". | V13.2.1, V13.2.2 | Load policies from a read-only bundle built in CI. Enable OPA's own authorization so callers can only query decisions. Reachable from the API only. |
| 003-F4 | Low | No | Nothing says what happens to an operation with no policy. | A new route ships without `x-roles` and its behaviour is undefined. | SC-X.1 | `default allow := false`, plus a CI test that every served route exists in the contract with `x-roles`. |

**Verdict: approve with conditions**

---

## ADR-004 — Job queue

**Traceability:** SC-X.9, SC-X.10, SC-ADM-3.2, SC-RFD-1.3, SC-REM-2.2, V13.2.1, V13.2.2, RA-001

**Good:** JSON messages; IDs instead of full records; bounded retries.

| ID | Severity | Blocks | Finding | Attack or failure | Breaks | Recommended change |
|---|---|---|---|---|---|---|
| 004-F1 | High | Yes | Redis has no password, justified by RA-001. RA-001 accepts plaintext traffic **because** every service authenticates its clients. This decision removes that control. | Anything that can reach Redis can read every session (staff included), queue jobs for any tenant, and reset rate limits. | SC-X.10, V13.2.1; under the risk policy it also voids RA-001 | Redis ACL users, one per service, each limited to the keys and commands it needs. The "no credentials to manage" benefit is one secret per service. |
| 004-F2 | High | Yes | Refunds are queued and retried (see `vendor-reviews.md`), but the ADR doesn't require jobs to be safe to run twice. | The provider processes a refund, the reply times out, the job retries, and the money leaves twice. No attacker needed. | SC-RFD-1.3 | Every job must be safe to repeat. Refund jobs send the refund's stored ID to the provider as its idempotency key and check status before retrying. SMS jobs record the send before retrying. |
| 004-F3 | Medium | Yes | Sessions and jobs share one Redis. | A flood of jobs fills memory and signs everyone out. A compromised worker can read sessions it has no need for. | V13.2.2 | Two small Redis instances: sessions and rate limits (API only), and the job broker. |
| 004-F4 | Medium | Yes | Emails need the **raw** pay link, invite or sign-in token, but only hashes are stored. | The worker can't look the token up, so developers will put raw tokens in job arguments, where the job dashboard shows them. | SC-ADM-3.2, SC-AUTH-2.1 (which conflict here) | The worker generates the token when it builds the message and stores only the hash. Pay links need a `pay_tokens` table, so each reminder can carry its own link. |
| 004-F5 | Medium | Yes | `celery-node` has had no release since April 2022. | The one library between the API and the worker gets no security fixes. | V15.2.1 | Test alternatives in step 3: a small in-house publisher for the Celery JSON format, or a queue table in PostgreSQL that the worker polls. |
| 004-F6 | Low | No | "JSON" is stated, but not that anything else is refused. | A later settings change enables pickle, and a queued message becomes code execution. | SC-X.10, V1.5.2 | Pin `accept_content` and `result_accept_content` to JSON (Celery's default today), validate each job's arguments against a schema, and add a test that a pickle message is rejected. |

**Verdict: approve with conditions**

---

## ADR-005 — Identity and sessions

**Traceability:** SC-AUTH-1.1 to 3.2, SC-SSO-1.1 to 1.3, SC-ORG-3.2, SC-ADM-1.1, SC-API-2.2, V6.3.4, V6.8.1, V7.1.1, V7.3.1, V7.3.2, V7.4.2

**Good:** Keycloak for passwords and MFA; authorization code flow with PKCE; server-side sessions that can be revoked; `__Host-` cookie.

| ID | Severity | Blocks | Finding | Attack or failure | Breaks | Recommended change |
|---|---|---|---|---|---|---|
| 005-F1 | Critical | Yes | An identity from a tenant's own provider is **linked automatically** to any existing user with the same email. | An attacker signs up, connects an identity provider they control, and has it assert a victim's email. They're now signed in as the victim. Because staff share the realm (005-F3), the victim can be a staff member, which reaches every tenant. | SC-SSO-1.1, V6.8.1 | Never link by email. Identify users by provider plus the provider's subject ID. Link to an existing account only when the tenant has verified that email's domain **and** the user has signed in to the existing account to confirm. |
| 005-F2 | High | Yes | A session opened through one tenant's provider works in every organization the user belongs to. | An external accountant works for businesses A and B. A's administrator controls A's provider, signs in as the accountant, and reads B's invoices. | Not covered; see NEW-1 | Record in the session how the user signed in. A tenant's provider only opens that tenant; other organizations need the user's own Duebird sign-in. |
| 005-F3 | High | Yes | Staff and customers share one realm. | Any weakness in customer sign-in, such as 005-F1, is also a weakness in staff sign-in. | SC-ADM-1.1, contract `staffSession` | A separate staff realm with MFA always on, no self-registration, no brokered providers, and its own cookie. |
| 005-F4 | High | Yes | A magic link creates a session directly, skipping MFA and enforced SSO. | Someone with access to an owner's inbox signs in without the second factor. An employee removed from the company's provider keeps signing in by magic link. | SC-AUTH-2.2, V6.3.4 | A magic link replaces only the password: ask for MFA when enrolled. Refuse magic links where the organization enforces SSO. |
| 005-F5 | Medium | Yes | Sessions last 30 days and renew on every request, with no maximum age. | A stolen cookie stays valid for as long as the thief keeps using it. | V7.1.1, V7.3.2 | Set an idle timeout and an absolute limit, and record the reasoning. Proposed: members 12 hours idle, 14 days absolute; staff 30 minutes idle, 8 hours absolute; a fresh MFA check before refunds. |
| 005-F6 | Medium | No | The ADR doesn't say how access ends early. | A removed member's session keeps working. A revoked API key's tokens stay valid for up to 15 minutes, while the contract promises 5. | SC-ORG-3.2, V7.4.2, contract `revokeApiKey` | Keep a per-user index of sessions and delete them on role change, removal and MFA reset. Check the key's revocation status when a token is used, or shorten token life to 5 minutes. |

**Verdict: rework**

---

## ADR-006 — PDF rendering

**Traceability:** SC-PDF-1.1 to 1.3, SC-X.11, V13.2.2, V13.2.5

**Good:** autoescaping on; JavaScript off; uploaded logo instead of a URL.

| ID | Severity | Blocks | Finding | Attack or failure | Breaks | Recommended change |
|---|---|---|---|---|---|---|
| 006-F1 | High | Yes | Chromium runs inside the worker container and shares its network and credentials. Playwright also starts Chromium **without** its sandbox by default. | A browser bug triggered by tenant content gives code execution next to the database password, vendor API keys and Redis. | V13.2.2 | A separate renderer container that takes HTML and returns a PDF: no secrets, no outbound network, non-root, read-only filesystem, browser sandbox on. It moves Chromium's memory rather than adding to it. |
| 006-F2 | Medium | Yes | Nothing limits what the renderer may fetch. Chromium makes its own requests, so ADR-009's safe client doesn't apply. | HTML that slips past escaping loads an internal address and prints the answer into the PDF. | SC-PDF-1.3, V13.2.5 | Embed the logo and fonts in the HTML as data URIs and abort every request the page makes. The network isolation in 006-F1 is the real control; this is the second layer. |
| 006-F3 | Medium | No | Tax provider fields go straight into the template. | A compromised vendor sends unexpected fields or a very long string that a later template change renders unescaped. | SC-PDF-1.2 | Validate the response against the schema in `vendor-reviews.md` before rendering; hold the invoice in draft if it fails. Ban Jinja2's `safe` filter in CI. |
| 006-F4 | Low | No | One browser is reused for 100 renders across tenants, with no time limit. | Cached content from one tenant is available to the next render. One heavy document blocks all PDFs. | V15.2.2 | A new browser context per document, and a hard time limit per render. |

**Verdict: approve with conditions**

---

## ADR-007 — File storage

**Traceability:** SC-ATT-1.1 to 1.3, SC-API-3.1, SC-CUS-1.2, V5.4.3, V13.2.2, RA-001

**Good:** server-generated keys; content inspection before storage; access checked before a link is issued.

| ID | Severity | Blocks | Finding | Attack or failure | Breaks | Recommended change |
|---|---|---|---|---|---|---|
| 007-F1 | High | Yes | Download links work for 7 days, for anyone who has them. | An export link is forwarded, or stays in a removed member's inbox, and a tenant's full customer list is downloadable for a week. | SC-API-3.1 (15 minutes) | Emails link to a Duebird page that checks access, then issues a link valid for 5 minutes (15 for exports). The email never expires, so the ADR's reason for 7 days goes away. |
| 007-F2 | Medium | Yes | Redirecting browsers to MinIO needs MinIO to be reachable from outside, but no route to it exists in the architecture. | Someone publishes MinIO's port to make downloads work, which exposes its whole API and breaks RA-001's "never on the host" condition. | RA-001 controls, V13.2.2 | Add a `files.` host in Caddy that forwards only signed GET requests to the bucket. Never expose the MinIO console or API. |
| 007-F3 | Medium | No | After the redirect, MinIO serves the file, so the API's response headers don't apply. | A file opens in the browser instead of downloading. | SC-ATT-1.3 | Put `Content-Disposition: attachment` in the signed parameters and set `nosniff` on the `files.` host. |
| 007-F4 | Medium | No | Uploads aren't scanned for malware. The ASVS baseline marks this applicable, but no criterion covers it. | An infected PDF is uploaded as a receipt and opened by a colleague or accountant. | V5.4.3; see NEW-2 | Decide openly: scan in the worker before the file can be downloaded, or record a risk acceptance. |
| 007-F5 | Low | No | Storage paths contain the internal sequential organization ID, and both services can reach the whole bucket. | Signed links reveal how many tenants exist. | ADR-002's own goal, V13.2.2 | Use the public UUID in paths, and separate MinIO accounts for the API and the worker. |
| 007-F6 | Low | No | Nothing removes old exports and report outputs. | A deleted customer's personal data survives in old export files. | SC-CUS-1.2 | Delete exports after 7 days and old report outputs on a schedule. |

**Verdict: approve with conditions**

---

## ADR-008 — Staff backoffice

**Traceability:** SC-ADM-1.1 to 3.2, SC-ORG-5.2, SC-RFD-1.3, V13.4.5, V16.2.1, contract `adminImpersonate`

**Good:** a reason and a time limit for impersonation; start and end are audited.

| ID | Severity | Blocks | Finding | Attack or failure | Breaks | Recommended change |
|---|---|---|---|---|---|---|
| 008-F1 | High | Yes | Inside the API, admin routes only need "an authenticated session". The staff check exists only in the proxy's routing. | One routing mistake, or any difference in how Caddy and Express read a path, and a customer reaches staff functions. | SC-ADM-1.1 | The API requires a session from the staff realm with MFA on every admin request. Keep the network rule as the second layer. |
| 008-F2 | High | Yes | During impersonation the staff member **becomes** the user, so the audit log names the customer for everything staff do. `audit_events` has no column to record both. | A staff member reads or changes data and the trail blames the customer. The customer can't prove otherwise. | SC-ORG-5.2, SC-ADM-2.2 | The session carries both identities: `actor` (staff) and `on_behalf_of` (user). Add `on_behalf_of_user_id` and `reason` to `audit_events`, and write both on every event. |
| 008-F3 | High | Yes | "No special cases in handlers" means staff can issue refunds and credit notes while impersonating. | A staff member, or someone with their session, moves a customer's money. | SC-ADM-2.1, SC-RFD-1.3 | A policy rule: when `on_behalf_of` is set, deny refunds, credit notes, API keys, SSO, and role changes. Better, make impersonation read-only for v1.0. |
| 008-F4 | High | Yes | The job dashboard is on a public host behind one shared password. Flower can also **start** and cancel jobs, not only show them. | Whoever guesses or finds the password sees every tenant's jobs and can launch new ones. No record of who did it. | SC-ADM-3.1, V13.4.5 | Remove the public `jobs.` host. Staff network only, signed in through the staff realm, with the task-control API disabled. |
| 008-F5 | Medium | No | Impersonation isn't limited to the organization in the request. | Support opens a session as an accountant to help business A and can also see businesses B and C. | Not covered; see NEW-3 | Bind the session to one organization, and refuse staff accounts as targets. |
| 008-F6 | Low | No | Nothing watches staff access. | Slow browsing through many organizations goes unnoticed. | SC-X.8 | Alert on unusual numbers of organizations viewed or impersonated per staff member per day. |

**Verdict: rework**

---

## ADR-009 — Outbound HTTP

**Traceability:** SC-X.11, SC-WHK-1.1, V13.2.4, V13.2.5, V15.3.2

**Good:** this is the strongest of the eight. The address is checked at connect time, redirects are refused, limits are set, and a CI rule protects the pattern.

| ID | Severity | Blocks | Finding | Attack or failure | Breaks | Recommended change |
|---|---|---|---|---|---|---|
| 009-F1 | Medium | No | Two components make outbound requests without the safe client: Keycloak, to identity provider addresses that **tenants choose**, and Chromium. | A tenant owner sets an SSO issuer that points Keycloak at an internal address. | SC-X.11 | The API fetches and checks the provider's metadata with the safe client, then writes the checked endpoints into Keycloak. Chromium is covered by 006-F1. |
| 009-F2 | Medium | No | There is no network-level second layer. The ADR rejects a proxy because webhook destinations can't be allowlisted. | One bypass of the client, and nothing else stands between it and the internal network. | V13.2.5 | An egress proxy doesn't need an allowlist here: it can **deny** private ranges and allow the rest. Stripe's open-source Smokescreen does this for webhooks. Add it, or record why not. |
| 009-F3 | Medium | No | The mock vendors run on the private network, which the client refuses. | A developer adds a "skip checks" option to make the mocks work, and it reaches webhook delivery. | SC-WHK-1.1 | Named vendor hosts in configuration get their own client instance. Webhook delivery uses a separate one with no exceptions possible. |
| 009-F4 | Low | No | The rules name specific ranges and libraries, and miss others. | Carrier-grade NAT addresses, IPv4 written as IPv6, other ports, or Node's own `http` module slip through. | SC-X.11 | Allow only globally routable addresses on port 443, normalising IPv6 first. Extend the CI rule to `http`, `https`, direct `undici` and `httpx`. |

**Verdict: approve with conditions** (none blocks acceptance)

---

## Architecture document

| ID | Severity | Finding | Recommended change |
|---|---|---|---|
| ARC-F1 | Low | Audit events are written in the request's transaction, so a denied or failed action rolls its own audit record back. | Write denials and failures outside the transaction (SC-X.9). |
| ARC-F2 | Low | The diagrams don't show the changes above: a renderer container, a second Redis, a `files.` host, a staff realm, no `jobs.` host. | Update with the revised ADRs, before the data flow diagrams in step 4. |

The rules that connect payments, refunds and credit notes weren't reviewed here. Step 6 covers them with attack trees.

## Gaps this review found in our own requirements

The review checks the design against the criteria, but it also showed where the criteria fall short. Proposed additions to `user-stories.md`, once agreed in the design meeting:

| ID | Proposed criterion | From |
|---|---|---|
| NEW-1 | A session opened through a tenant's identity provider gives access only to that tenant's organization. | 005-F2 |
| NEW-2 | Uploaded files are scanned before anyone can download them, or a risk acceptance is in force. | 007-F4 |
| NEW-3 | An impersonation session is limited to one organization and can't target staff. | 008-F5 |
| NEW-4 | Every background job can run twice without repeating its effect. | 004-F2 |

SC-ADM-3.2 also needs rewording: it tells the worker to look up tokens that SC-AUTH-2.1 stores only as hashes (004-F4).

> This is the review as written before the meeting. It isn't updated afterwards; the ADRs hold the current design.

## Next

1. Design meeting: the tech lead answers each blocking finding. Disputes about severity go to the engineering manager, as the bug bar says.
2. The tech lead revises the ADRs. ADR-005 and ADR-008 come back for a second review.
3. ADRs move from Proposed to Accepted, and the remaining findings become tickets.
