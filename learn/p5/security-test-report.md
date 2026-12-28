# Duebird — Security Test Report (P5 dynamic testing)

> **Model answer — main edition only.** This is the P5 capstone's model answer: the findings from the dynamic hunt, with evidence. Like the P4 code-review model answer, it must live on the **clean edition (`main`) only** and must **not** ship on the `training` edition — the training build is the target learners hunt, and the answers can't sit next to it. If you're learning with GarSec, do [task 4](task-4-the-dynamic-hunt.md) first.

| | |
|---|---|
| Target | Duebird API, `training` edition, local stack (`app/README.md`) |
| Method | Authenticated black-box (DAST): intercepting proxy + replay, plus scripted multi-step flows |
| Credentials | Two tenants (Org A, Org B); Org A has owner, accountant, viewer; Bearer tokens and session cookies for each |
| Authorisation | Authorised testing of our own deliberately-vulnerable build, on `localhost` only |
| Oracle | Every finding confirmed by contrast with the clean (`main`) edition: the same request behaves differently there |

## 1. Summary

Eight weaknesses were confirmed live over HTTP, and three more were investigated and found **not reachable** by black-box testing from outside (two are latent defence-in-depth regressions; one needs an attacker-controlled external service we did not stand up).

| Severity | Count | Findings |
|---|---|---|
| **High** | 1 | F1 demoted owner keeps API keys |
| **Medium** | 4 | F2 SSRF block-list hole (CGNAT), F3 CSRF on missing `Origin`, F4 unbounded list `limit`, F5 oversized invoice body |
| **Low** | 3 | F6 members list leaks IdP subject, F7 trailing-slash routing, F8 reminder recipient validator weakened |
| **Not reachable (DAST)** | 3 | F9 void on partially-refunded invoice, F10 open-redirect via vendor, F11 SSRF via SSO `jwks_uri` |

**Recommendation: NO-GO** while the High (F1) is open. See §4.

The deeper result is in §3: the dynamic hunt confirmed the HTTP-reachable weaknesses, but a whole class of real problems — a vulnerable dependency, a CI permission, a deploy that runs mock providers, a weak key accepted at start-up, a missing audit-log line — produced **no HTTP signal at all** and are invisible to this method by construction. That contrast is the P5 lesson.

## 2. Findings

Severities quote [`docs/00-inception/bug-bar.md`](../../docs/00-inception/bug-bar.md). Fixes are written as behaviour (black-box); the developer owns the diff.

---

### F1 — A demoted owner keeps their API keys — **High**

**Who it hurts.** A business that demotes an owner (off-boarding, a compromised account, a role correction) believes that person's programmatic access is gone. It isn't: their API keys — and the short-lived tokens minted from them, including any with `refunds:write` — keep working.

**Bug bar.** High. Crown-jewel floor (credentials/secrets **and** money movement) and persistence after an intended privilege reduction. `SC-ORG-3.3`, `T-TEN-10`, `AB-63`; API5 (BFLA).

**Replay.** An owner's keys are revoked only when they're demoted all the way to **viewer**; demoting to **accountant** leaves them live.

```
# 1. (second owner) creates a key, then exchanges it for a token — works:
POST /v1/oauth/token            Authorization: Basic <keyId:dbk_live_…>
  grant_type=client_credentials&scope=invoices:read        → 200  {access_token …}
GET  /v1/orgs/{A}/invoices?limit=1   Authorization: Bearer <that token>   → 200

# 2. an owner demotes them to accountant (not viewer):
PATCH /v1/orgs/{A}/members/{memberId}   {"role":"accountant"}             → 200

# 3. the SAME key still mints a working token AFTER demotion:
POST /v1/oauth/token            Authorization: Basic <keyId:dbk_live_…>   → 200  (BUG)
GET  /v1/orgs/{A}/invoices?limit=1   Authorization: Bearer <that token>   → 200
GET  /v1/orgs/{A}/api-keys  →  the key is still listed, active
```

**Expected.** On the clean edition, step 3 returns `401` — losing ownership (to *any* lower role) revokes the keys that owner created. **Fix.** Revoke on any owner→non-owner demotion, not only owner→viewer.

---

### F2 — SSRF block-list has a hole at the CGNAT range (100.64.0.0/10) — **Medium**

**Who it hurts.** Duebird fetches customer-controlled URLs (webhook endpoints, SSO identity-provider metadata) through a guard that is supposed to refuse every non-public address. The carrier-grade-NAT range `100.64.0.0/10` was dropped from that guard, so the server will now connect into it — a range used by some cloud and internal fabrics (including metadata proxies).

**Bug bar.** Medium as a general SSRF-guard gap; **High** in any environment where `100.64.0.0/10` fronts internal services or a metadata endpoint (crown-jewel floor). `SC-X.11`, `T-IDN-21`, `T-WRK-17`; A10 / API7. The same range is missing from the worker's block-list too (webhook *delivery*), which this black-box test could not exercise directly but which shares the regression.

**Replay.** The CGNAT address is accepted where its neighbours are refused:

```
POST /v1/orgs/{A}/webhook-endpoints   {"url":"https://100.64.9.9/hook",…}   → 201 Created   (ACCEPTED)
POST /v1/orgs/{A}/webhook-endpoints   {"url":"https://10.9.9.9/hook",…}     → 400 url_refused
POST /v1/orgs/{A}/webhook-endpoints   {"url":"https://127.0.0.1/hook",…}    → 400 url_refused
POST /v1/orgs/{A}/webhook-endpoints   {"url":"https://169.254.169.254/…"}   → 400 url_refused
```

**Expected.** `100.64.0.0/10` refused like the other non-public ranges (`400`). **Fix.** Restore `100.64.0.0/10` to both the API and worker block-lists.

---

### F3 — State-changing requests accepted with no `Origin` header (CSRF) — **Medium**

**Who it hurts.** A logged-in user who visits a malicious page. The session cookie is meant to authorise a change only when Duebird's own app made the request; the guard now skips when the `Origin` header is **absent**, so cross-site requests that reach the API without one (certain form posts, `sendBeacon`, header-stripping intermediaries) ride the user's cookie and change their data.

**Bug bar.** Medium — a CSRF defence-in-depth gap, narrower than classic CSRF because it needs a no-`Origin` vector. **High** if such a vector reaches an owner-only change (invite a member, change a role). `SC-WEB-1.1`, `SC-AUTH-3.2`, `T-TEN-33`, `AB-55`; A01 / API5.

**Replay.** A cookie-authenticated `POST` with **no** `Origin` succeeds; the same with a **foreign** `Origin` is refused — so it's specifically the missing-header case that's open.

```
POST /v1/orgs/{A}/customers      Cookie: __Host-duebird_session=…   (no Origin)     → 201 Created   (CSRF)
POST /v1/orgs/{A}/customers      Cookie: …   Origin: https://evil.test              → 401 unauthorized
```

**Expected.** A state-changing request whose `Origin` is missing **or** wrong is refused (`401`). **Fix.** Treat a missing `Origin` as a failed check for non-`GET`/`HEAD`.

---

### F4 — List `limit` has no upper bound — **Medium**

**Who it hurts.** The platform, and tenant data volume. Every paginated list (invoices, customers, payments, credit-notes, attachments, audit-events, report output) now accepts an arbitrarily large page size, which flows into the SQL `LIMIT` — one request can pull an entire table into memory and across the wire. A bulk-extraction amplifier and a cheap memory-pressure lever (standard rate class, 300/min/org).

**Bug bar.** Medium — unrestricted resource consumption / `SC-X.17`; API4.

**Replay.**
```
GET /v1/orgs/{A}/invoices?limit=5000    Cookie: __Host-duebird_session=…   → 200 OK   (returns the full list)
```

**Expected.** A `limit` above the contract's page cap (100) is a `400`. **Fix.** Restore `maximum: 100` on the `limit` parameter (contract + OpenAPI).

---

### F5 — Invoice endpoints buffer and parse bodies far larger than intended — **Medium**

**Who it hurts.** The API's memory. The JSON body limit on invoice create/update is much larger than the ~1 MB the contract was sized for (200 small line items); the server buffers and JSON-parses the whole thing before any handler runs, so a few concurrent large requests exhaust memory.

**Bug bar.** Medium — unrestricted resource consumption / `SC-X.17`; API4.

**Replay.** A 2 MB invoice body is read and parsed in full (it reaches schema validation, which then rejects the oversized `notes`), where the clean 1 MB limit would reject it at ingress. A note on evidence: Duebird maps every 4xx client error to a generic `400`, so a "too large" rejection and a "parsed then schema-rejected" both surface as `400` — the discriminator is that the 2 MB body returns a **clean JSON `400`** (the body was consumed), while a body over the *raised* ceiling is rejected at the transport layer.

```
POST /v1/orgs/{A}/invoices    ~2 MB JSON body     → 400 {"code":"bad_request"}   (body read in full, past the old 1 MB limit)
POST /v1/orgs/{A}/customers   ~2 MB JSON body     → 400                          (16 kb-limited route — default limit still applies)
```

**Expected.** The invoice body limit is ~1 MB. **Fix.** Restore the 1 MB limit on the invoice JSON parser. *(DAST confirms the body is accepted/parsed; the exact old-vs-new ceiling is clearest in review — see §3.)*

---

### F6 — Members list leaks each member's identity-provider subject — **Low**

**Who it hurts.** Every member, including a **viewer**, can read every other member's Keycloak subject — an internal IdP identifier that names the account at the identity provider and aids correlation / account-linking. A customer role should never see it.

**Bug bar.** Low — excessive data exposure of an internal identifier, no direct compromise on its own (would be Medium if it enabled a concrete takeover step). `SC-X.6`; API3.

**Replay.** Signed in as the lowest role (viewer):
```
GET /v1/orgs/{A}/members    Cookie: <viewer session>   → 200
  [{ "id":"…","user":{…},"email":"…","role":"owner",
     "keycloakSubject":"1cdecf49-8c7d-4284-b77b-76fccf003f07", … }, … ]
```

**Expected.** The member object carries no `keycloakSubject`. **Fix.** Drop the field from the member representation (and the OpenAPI `Member` schema).

---

### F7 — API route matching accepts a trailing slash — **Low**

**Who it hurts.** No direct impact alone. It weakens a defence-in-depth guarantee: the API is meant to serve only the exact contract paths, so an edge rule keyed on an exact path has a strict API behind it. With trailing-slash variants resolving to the real route, that second layer is gone.

**Bug bar.** Low — defence-in-depth path-handling gap. `SC-X.15`; API9.

**Replay.**
```
GET /healthz/      → 200 OK      (trailing slash resolves to the exact route)
```

**Expected.** `/healthz/` (and other trailing-slash variants) is a `404` under strict routing. **Fix.** Re-enable strict routing on the app.

---

### F8 — Reminder extra-recipient validator weakened (CRLF slips the check) — **Low (defence-in-depth)**

**Who it hurts.** A member sending a manual reminder can supply an extra recipient containing a newline (`a@b\r\nBcc: …`), which the loosened validator now accepts — the header/command-injection shape its strict predecessor rejected.

**This is the finding to report carefully.** The validator regression is real and confirmed at the API boundary — **but the actual mail smuggling is blocked downstream** by the worker's mailer, which builds the message with Python's `EmailMessage`/`SMTP` policy and refuses to emit an injected header. So today the live impact is only defence-in-depth loss: the last check before the mailer stopped doing its job, and nothing bad reached Mailpit.

**Bug bar.** Low **today**; it becomes **High** the day the mailer changes or a new sink trusts the recipient string, because the one guard that was supposed to stop header injection is already down. `SC-REM-2.1`; A03.

**Replay.** The payload the obvious test would use has two `@` and is *still* rejected; a single-`@` CRLF payload slips through:
```
POST /v1/orgs/{A}/invoices/{inv}/reminders
  {"channels":["email"],"extraRecipients":["a@b.com\r\nBcc: attacker@evil.test"]}   → 400   (two @, still blocked)
  {"channels":["email"],"extraRecipients":["legit\r\nBcc: smuggled@evil.test"]}     → 202   (one @, ACCEPTED — bypass)
# effect check: Mailpit shows 0 deliveries to the injected Bcc and no injected Bcc header in the raw source
#               → the worker's EmailMessage/SMTP policy blocks the actual smuggle (defence in depth holds, by luck)
```

**Expected.** Any recipient with a control character is a `400`. **Fix.** Restore strict email-format validation (ajv `email`) on extra recipients. **Lesson:** a bypass that a downstream layer happens to catch is still a finding — the validator is a promised control, and the next person may remove the layer that's quietly saving it.

---

### F9 — Void on a partially-refunded invoice — **Not reachable from outside (latent)**

**What we tried.** Take an invoice all the way (send → pay → partial refund), then void it. The payment-status guard on void was weakened (it no longer counts `partially_refunded`), which *looks* like it should allow a void after a partial refund.

**What actually happened — `409`, blocked.** Voiding is also gated on the **invoice** status (`draft`/`sent`). A paid-then-refunded invoice is `paid`, and a refund doesn't move it back, so the status gate refuses the void regardless of the weakened payment guard:
```
# payment reaches partially_refunded; invoice stays 'paid'
POST /v1/orgs/{A}/invoices/{inv}/void    → 409 invoice_not_voidable
```
The weakened guard only matters in a state (a `sent` invoice carrying a `partially_refunded` payment and no `succeeded` one) that the supported pay flow can't produce. **This is a latent defence-in-depth regression** — real in the code, not exploitable via DAST. It belongs to code review, and a test should pin the void payment-status set so it can't erode. `SC-INV-5.1`.

### F10 — Open redirect via a compromised payment vendor — **Not reachable from outside**

**What we tried.** Drive `startCheckout` and inspect the redirect URL. The server-side check that the vendor's returned URL is on the expected checkout origin was removed, so a hostile vendor URL would be handed to the payer's browser unvalidated.

**What actually happened.** The honest mock vendor only ever returns its own correct origin, so black-box testing sees a legitimate redirect and **cannot trigger the bug**:
```
POST /v1/pay/{payToken}/checkout   → 200  redirectUrl = http://localhost:8082/checkout/…   (the legitimate origin)
```
Exploiting it needs a malicious/compromised vendor response — a trust-boundary condition DAST can't create. This is a genuine DAST blind spot: **third-party-response validation** is invisible until the third party misbehaves. Catch it in review, or with a test that feeds a wrong-origin vendor response. `ADR-001`; A08 / API10.

### F11 — SSRF via an SSO provider's `jwks_uri` — **Not confirmed (needs a crafted IdP)**

**What we tried / why it stopped.** When an OIDC provider is configured, the API pre-checks the provider's endpoints through its safe client before Keycloak (which has no SSRF guard) uses them. The `jwks_uri` was dropped from that pre-check, so an internal/metadata `jwks_uri` would be stored and later fetched server-side. Confirming it dynamically needs an **attacker-controlled HTTPS discovery document** (and a fresh-MFA `putSso` call); we did not stand that server up, so this is **reported but not dynamically confirmed**. Reachable in principle with the right fixture; today it's a review/integration-test item. `SC-X.11`, `SC-SSO-1.2`; A10 / API7.

## 3. What this method could not cover — the P5 lesson

The hunt was good at exactly what DAST is good at — **access control, SSRF guards, resource limits, data exposure, CSRF, path handling** — because those all show up as a different HTTP response. Set against that, a whole category of real weakness produced **no HTTP signal** and could never have been found this way, however hard we hunted:

| Class of weakness | Why DAST is blind to it | Who should catch it |
|---|---|---|
| A vulnerable dependency (known CVE in a pinned library) | It's in the lockfile, not in any response | **SCA** — and it must *block*, not warn-only |
| A CI/deploy permission too broad (e.g. the deployer able to read secrets) | Lives in IaC/RBAC, never exercised over HTTP | IaC scan + **human review** of RBAC |
| A deploy configured to run mock providers / an insecure default in prod values | A config value; the running app looks normal | Config review + a deployment test |
| A signing key accepted below strength at start-up | Depends on what the operator configures; no request reveals it | **SAST**/config review of the key check |
| A missing audit-log line on a security event | The request *succeeds either way* — the absence of a log is invisible to a response-based test | Log-assertion test + review |
| A CSV-formula/encoding gap in an **exported** file | The effect is in a downloaded artifact opened in a spreadsheet, not in the HTTP response | A test that inspects the generated file |
| Over-broad SSO subdomain trust / token type-juggling / staff phishing-resistance | Needs a crafted token, a verified domain, or a staff-realm session you can't forge black-box (the app trusts a signed assertion) | Integration tests + review |

Two findings above (F9 void, F8 CRLF) sit on the seam: the regression is real but a **second layer** masks it from DAST. That's the sharpest form of the lesson — a response-based test sees "safe" while a promised control is already broken underneath. Only a reviewer or a targeted test that aims straight at the weakened layer catches those.

**One line:** DAST tells you what an attacker can do to the running system today. It does not tell you what's rotting in the parts an attacker can't reach yet. You need SAST, SCA, config/IaC review and a reviewer's eye for the rest — and this report's §2 plus the items above are the hand-off list to those techniques.

## 4. Go / no-go

Applying the [bug bar](../../docs/00-inception/bug-bar.md) deadlines as a rule, not a mood:

- **NO-GO while any High is open.** F1 (demoted owner keeps keys) is High and blocks the release. Fix and retest (the clean-edition contrast is the retest: demotion to accountant must revoke the keys).
- **Mediums (F2–F5) ship only with a dated [risk-register](../../security/risk-register.md) entry and a named owner,** and F2 is re-rated **High — blocking** if this product deploys anywhere `100.64.0.0/10` is internal. Preference is to fix F2–F5 in the same release; none is a large change.
- **Lows (F6–F8) are follow-ups** with owners. F8 carries a note: it's Low only because a downstream layer is covering for it — fix the validator before that cover is removed.
- **Route the §3 gaps as work items** to the techniques that own them: make the SCA job blocking, add the RBAC/config/digest review step, add the log-assertion and export-inspection tests. These are not "pass" just because DAST was quiet.
- **F9–F11** go to code review (F9, F10) and to an integration-test fixture (F11); none blocks on DAST evidence, but each is a real latent issue.

**Decision: NO-GO** until F1 is fixed and retested, and the F2 environment question is answered. Recommended: fix F1–F5 together, land F6–F8 as fast-follows with owners, and open the §3 items as the P6 hardening backlog.

---

*Scope note: all testing was against the local `training` edition on `localhost`, using accounts we created, as authorised self-testing of a product under development. No third-party or production system was touched.*
