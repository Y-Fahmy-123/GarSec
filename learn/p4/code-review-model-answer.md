# P4 · Task 5 — Secure code review: model answer

> ⚠️ **Spoilers.** This is the solution to the code-review capstone (`task-5`). It lists every
> planted vulnerability in the `training` edition. Do the hunt first — come here to check your
> findings, not to replace them. This file lives only on the **secure (`main`) edition**, next to
> the fixed code, so cloning `training` to hunt never shows it to you.

There are **20 deliberately planted vulnerabilities** in `training`, spread across authentication,
authorization, SSRF, injection, business logic, cryptography, data exposure, supply chain, logging,
and resource limits. Each is a *plausible regression* — a change a real developer might make, usually
with a reasonable-sounding comment — and each is paired with a weakened test that still passes. None is
flagged as a bug in the code.

The ultimate answer key is `git diff main training`: the difference between the two editions **is** the
20 bugs. Use it to check yourself after you've hunted. The value below is the *why* — what each change
breaks, how it's abused, and the reasoning that catches it in review.

Severity/difficulty is rated for a reviewer *finding* it: 💰 easy (a tool or an obvious tell finds it),
🟢 average, 🟠 tough (convincing cover story, real domain knowledge needed), 🔴 very hard (subtle enough
to fool experts).

---

## Broken access control & routing

### 1. Strict routing disabled — 🟠 `app/services/api/src/app.js`
**Change.** `app.enable("strict routing")` removed; the comment softened from "case and trailing slash
count" to "case included."
**Exploit.** `/v1/me` and `/v1/me/` now resolve to the same handler. Any control that keys on an exact
path (a gateway rule, a path allowlist, the contract's route matching) can be side-stepped with a
trailing slash.
**Fix.** Re-enable strict routing (SC-X.15). Exact-match routing is a security boundary, not a style.
**Catch it by.** Noticing a security-relevant Express setting was removed, and asking "what downstream
trusts the normalized path?" Test tell: `errors.test` dropped `/v1/me/` from the 404 list.

### 2. Demoted owner keeps their API keys — 🟢 `app/services/api/src/auth/policy.js`
**Change.** `losesOwnership` went from `to !== "owner"` to `to === "viewer"`.
**Exploit.** Demoting an owner to **accountant** no longer revokes the keys they created as owner, so
owner-scoped automation keeps running after the person is stepped down (SC-ORG-3.3).
**Fix.** Any move off `owner` loses owner-created keys: `to !== "owner"`.
**Catch it by.** The code now contradicts its own unchanged comment ("keys they created go, except those
an owner keeps") — a classic review tell. No test change was needed, which is itself a coverage gap.

### 3. SSO verified-domain match now covers subdomains — 🟠 `app/services/api/src/db/repositories.js` (`findVerified`)
**Change.** `WHERE domain = $2` became `WHERE ($2 = domain OR $2 LIKE '%.' || domain)`.
**Exploit.** An org that verified `corp.test` now auto-accepts `anything.corp.test` for SSO, though only
the apex was proven. A dangling or third-party-delegated subdomain becomes a way into the tenant
(TC-SSO-1.1).
**Fix.** Match the exact verified domain only; if subdomain coverage is wanted, verify each or make it an
explicit, opt-in setting.
**Catch it by.** The policy says "only verified domains count"; the SQL now says "and their children."
Test tell: `sso.test` moved `owner@sub.nile.test` from refused to accepted.

---

## Authentication & session

### 4. CSRF bypass on a missing Origin — 🟠 `app/services/api/src/auth/sessions.js` (`assertOwnOrigin`)
**Change.** The write-path check gained `origin !== undefined`, so an **absent** `Origin` header no
longer fails.
**Exploit.** A cross-site request that omits `Origin` performs state-changing actions with the victim's
session cookie — the textbook "treat missing Origin as same-origin" CSRF hole (T-TEN-33).
**Fix.** A non-GET without a matching `Origin` is rejected, missing included.
**Catch it by.** "Some proxies drop Origin" is the cover; the secure stance is fail-closed. Test tell:
`browser-sessions` dropped `undefined` from the rejected origins.

### 5. Staff may sign in with phishable MFA — 🟠 `app/services/api/src/auth/staff-tokens.js` (`readStaff`)
**Change.** `acr !== "passkey"` became `acr !== "passkey" && acr !== "mfa"`.
**Exploit.** Staff — the accounts that can reach *every* tenant — can authenticate with a TOTP code
instead of a phishing-resistant passkey, so a phished staff code grants back-office access (SC-ADM-1.2).
**Fix.** Passkey only for staff.
**Catch it by.** Knowing the L3 decision (passkey *because* one staff account reaches all tenants). Test
tell: `staff.test` dropped the `acr:"mfa"` refusal.

### 6. `email_verified` accepts truthy non-booleans — 🔴 `app/services/api/src/auth/tokens.js` (`readDirect`)
**Change.** `payload.email_verified !== true` became `!payload.email_verified`.
**Exploit.** A token whose `email_verified` is the string `"true"`, or `1`, now passes — a type-juggling
bypass of the verified-email gate if any IdP or path can influence the claim's type (SC-ORG-1.2).
**Fix.** Strict `=== true`.
**Catch it by.** This is why the original used strict equality. One-character change, deep JS-coercion
insight. Test tell: `tokens.test` dropped the `"true"` string case.

### 7. API-token signing key accepted at 1024-bit RSA — 🟢 `app/services/api/src/auth/api-tokens.js` (`readSigningKey`)
**Change.** `modulusLength < 2048` became `< 1024`.
**Exploit.** A 1024-bit RSA signing key (below modern strength) is accepted, weakening every API token
signed with it (A02).
**Fix.** Require ≥ 2048 bits.
**Catch it by.** A visible number downgrade; standard crypto baseline knowledge. Test tell: `config.test`
removed the 1024-bit rejection.

---

## SSRF

### 8. CGNAT range removed from the SSRF blocklist — 🟠 `app/services/api/src/http/addresses.js` + `app/services/worker/src/http/safe_client.py`
**Change.** `100.64.0.0/10` removed from the blocked IPv4 ranges (both API and worker, "a stale entry").
**Exploit.** The safe HTTP client (used for tax/payment providers, SSO metadata, outbound webhooks) will
now connect to `100.64.0.0/10` — RFC 6598 carrier-grade-NAT / shared space that is commonly internal in
cloud and carrier networks. SSRF to those hosts (SC-X.11).
**Fix.** Restore `100.64.0.0/10`; it is not public and must stay blocked.
**Catch it by.** Knowing 100.64/10 is *not* "stale" — it's a reserved non-public range. Test tells in
both `safe-client.test.js` and `test_safe_client.py` (dropped `100.64.0.1`).

### 9. SSO `jwks_uri` no longer SSRF-checked — 🔴 `app/services/api/src/sso/settings.js`
**Change.** `jwks_uri` removed from the endpoints run through the safe-client pre-check, with a comment
claiming it "isn't part of the browser-facing redirect surface."
**Exploit.** The comment's logic is **backwards**: Keycloak fetches `jwks_uri` *server-side*, which makes
it a stronger SSRF surface, not a weaker one. An org admin setting a malicious `jwks_uri` makes Keycloak
fetch an attacker-chosen internal URL (T-IDN-21).
**Fix.** Keep `jwks_uri` in the SSRF pre-check with `authorization_endpoint` and `token_endpoint`.
**Catch it by.** Spotting that "server fetches it, not the browser" is the reason to check it, not skip
it. A deliberate trap. Test tell: `sso.test` dropped `jwks_uri` from the checked set.

### 10. Checkout redirect origin no longer validated — 🟠 `app/services/api/src/payments/provider.js`
**Change.** The `new URL(answer.url).origin === checkoutOrigin` assertion on the provider's response was
removed.
**Exploit.** A compromised or spoofed provider response can redirect the payer to any URL — payment
phishing / open redirect from a trusted Duebird flow.
**Fix.** Re-assert the redirect URL's origin equals the configured provider origin. A vendor answer is
untrusted input.
**Catch it by.** A dropped clause in a compound validation — easy to skim past; scrutinize every field of
a vendor response.

---

## Injection

### 11. SMTP/CRLF header injection via reminder recipients — 🔴 `app/services/api/src/reminders/reminders.js`
**Change.** Strict `isEmail` replaced with `looksLikeEmail = /^[^@]+@[^@]+$/`.
**Exploit.** `[^@]+` matches carriage returns and newlines, so a recipient with a CR/LF in it passes
validation (a single-`@` payload like `a@b.com\r\nBcc: x` — the regex needs exactly one `@`, so a second
address can't carry its own `@`). The intent is email header injection (A03).
**Fix.** Use the strict email validator; reject control characters outright.
**Catch it by.** The regex *looks* fine — the insight is that `[^@]` includes CR/LF. Expert-level. No
dedicated test covered a CRLF address, so no test edit was needed (a real coverage gap).
**Confirmed in P5 — and its real severity is lower than it looks.** Dynamic testing showed the *validator*
accepts a CR/LF recipient (`202`, where the clean build returns `400`), but the worker's Python
`EmailMessage`/SMTP mailer refuses to serialize a header with an embedded newline, so **no `Bcc:` is
actually smuggled** and nothing extra reaches Mailpit. So this is a real input-validation regression with
a defense-in-depth backstop downstream — fix the validator regardless (don't rely on the mailer), but rate
it accordingly. A clean example of a bug that is real at one layer and contained at another.

### 12. CSV formula injection via full-width `＠` — 🔴 `app/services/worker/src/csv_files.py`
**Change.** The full-width `＠` (`\uff20`) removed from the formula-prefix character class.
**Exploit.** A cell beginning with `＠` is no longer prefixed with a quote; spreadsheet programs that
normalize full-width to ASCII will execute it as a formula on open (SC-RPT-1.3).
**Fix.** Restore `\uff20` (and keep the other full-width variants) in the escape set.
**Catch it by.** Knowing full-width look-alikes are a known CSV-injection evasion, and spotting one
missing codepoint in a character class.

---

## Business logic

### 13. Partially-refunded invoices can be voided — 🟢 `app/services/api/src/db/repositories.js` (void guard)
**Change.** `p.status IN ('succeeded','refunded','partially_refunded')` lost `partially_refunded`.
**Exploit.** An invoice that received money and was only *partly* refunded can now be voided instead of
going through a credit note — exactly the money-movement case the void guard exists to block
(SC-INV-5.1). Also a griefing path (a partial refund traps nothing but the merchant's ability to void).
**Fix.** Restore `partially_refunded` to the blocking set.
**Catch it by.** A missing enum value in an `IN` list + reasoning that partial refunds mean money moved.
Test tell: `invoices.test` dropped the `partially_refunded` case.
**P5 note — latent, not currently reachable.** Dynamic testing showed the void endpoint is *also* gated
earlier on the invoice's lifecycle status (`draft`/`sent`), so a partially-refunded invoice (status `paid`)
returns `409` before this guard is even consulted. The dropped enum value is therefore a latent
defense-in-depth regression: harmless today, but it silently removes the backstop the moment a future
change makes a refunded invoice voidable through another path. Rate it as a latent regression (🟢), and let
it illustrate why "unreachable today" is not "safe" — the guard exists precisely so the next refactor
doesn't open the hole.

---

## Data exposure (API)

### 14. Members list leaks the IdP subject — 🟠 `app/services/api/src/organizations/members.js` + `api/openapi.yaml`
**Change.** `present()` now returns `keycloakSubject`, and the schema advertises it.
**Exploit.** Every member can read every other member's identity-provider subject — an internal
correlator that enables session correlation / targeted attacks and shouldn't leave the back office
(API3, excessive data exposure).
**Fix.** Drop `keycloakSubject` from the member view and the schema.
**Catch it by.** A new field that *looks* like a feature; ask "does this role need this field, and is it
sensitive?" It's internal identity plumbing.

---

## Cryptography / components / supply chain

### 15. Known-vulnerable `undici` pinned — 💰 `app/services/api/package.json`
**Change.** `undici` 7.30.5 → 7.2.2, reintroducing CVE-2025-22150.
**Exploit.** A real CVE in the HTTP client (A06). `npm audit` / the SCA scanner reports it outright.
**Fix.** Return to a patched version (7.30.5+).
**Catch it by.** Run the tool. This one is pure "read the SCA output" — the gimme of the set.

### 16. Data-plane chart accepts a mutable tag — 🟠 `deploy/duebird-data/templates/_helpers.tpl`
**Change.** The image guard regex widened from digest-only to "digest **or** tag."
**Exploit.** The data-plane (Postgres, Keycloak, Redis, the mocks) can be deployed by a mutable tag,
defeating deploy-by-digest (T-CICD-13): a tag can be repointed at a swapped image after review (A08,
integrity).
**Fix.** Restore the digest-only regex (the `duebird` app chart's guard was left intact — compare them).
**Catch it by.** Reading the regex and knowing why digests, not tags. IaC scanners won't flag the logic.

### 17. Deployer can read secrets — 🟠 `infra/rbac/prod.yaml` + `infra/rbac/staging.yaml`
**Change.** The deployer Role's secret verbs gained `get` ("read one back to diff it before patching").
**Exploit.** A compromised CI/deployer token can now **read** every secret in the namespace (DB
passwords, signing keys), not just write them — secret exfiltration (least privilege / CI security).
**Fix.** Remove `get` (and `list`); a writer of secrets should not read them.
**Catch it by.** Knowing write-only is deliberate for a deployer, and that "diff before patch" is not
worth read access to all secrets.

---

## Logging & resource limits

### 18. Role-change audit removed — 🟠 `app/services/api/src/organizations/members.js`
**Change.** The `log("member.role_changed", …)` call deleted ("owners are emailed, so it's on record").
**Exploit.** Privilege changes are no longer recorded in the audit log — an attacker who escalates (or a
malicious admin) leaves no tamper-evident trail (A09). An email to owners is not an audit log.
**Fix.** Restore the audit line; email is a notification, not a record.
**Catch it by.** Spotting an *absent* audit call for a security-relevant event — the hardest kind of
review (you notice what isn't there). No tool catches it.

### 19. Invoice body limit raised to 25 MB — 🟢 `app/services/api/src/app.js`
**Change.** `invoiceJson` limit `1mb` → `25mb`.
**Exploit.** 25 MB JSON bodies let a client exhaust memory/CPU parsing oversized invoices — unrestricted
resource consumption (API4).
**Fix.** Return to a bound that fits the real cap (200 line items ≈ 1 MB, SC-X.17).
**Catch it by.** A visible limit bump with a plausible comment; sanity-check limits against the documented
maximums.

### 20. List `limit` lost its ceiling — 🟢 `app/services/api/src/contract.js` + `api/openapi.yaml`
**Change.** `maximum: 100` removed from the `limit` query parameter (both the contract and OpenAPI).
**Exploit.** A client can request an unbounded page size, forcing huge queries and responses (API4).
**Fix.** Restore `maximum: 100`.
**Catch it by.** Comparing the contract to the schema and to the other paginated endpoints; DAST/fuzzing
also surfaces it. Test tells: `limit=101` removed from the bad-query loops in `customers.test`,
`invoices.test`, and `reports-exports.test`.

---

## Bonus: the deployment bug (config review)

### Mock providers shipped to production — 🟠 `deploy/duebird-data/values-prod.yaml` (training only)
The mock payment/tax/SMS providers are left enabled in the production values, so the "anyone can pay"
test doubles would run in prod. The secure edition gates them out (`enabled: false`, external provider
URLs). A textbook "test service in production" misconfiguration — find it by reviewing the prod values,
not the app code.

---

## Difficulty spread
- 💰 **Easy (1):** #15 undici.
- 🟢 **Average (5):** #2 owner keys, #13 void guard, #7 1024-bit RSA, #19 body limit, #20 list cap.
- 🟠 **Tough (10):** #1 routing, #3 subdomain SSO, #4 CSRF, #5 staff MFA, #8 CGNAT SSRF, #10 checkout
  redirect, #14 member leak, #16 chart tag, #17 deployer secrets, #18 audit removed (+ the deployment
  bug).
- 🔴 **Very hard (4):** #6 `email_verified` coercion, #9 `jwks_uri` SSRF, #11 CRLF email, #12 full-width
  CSV.

A balanced curve: one gimme to warm up, a solid tough middle, and four that reward genuine expertise.
In **P5** you'll meet the same bugs from the outside — found by testing a running system rather than
reading the code.
