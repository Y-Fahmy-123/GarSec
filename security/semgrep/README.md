# Paved-road rules

Our own [Semgrep](https://semgrep.dev/docs/) rules for the security rules in [`app/CLAUDE.md`](../../app/CLAUDE.md). Public rule packs can't know that Duebird has one HTTP client and one repository layer; these do. They describe **how we build**, not known bugs, so a finding means "this went around the paved road", not "this is exploitable".

They run **warn-only** in [`paved-road.yaml`](../../platform/ci/paved-road.yaml). For how they fit with the other scanners, see [the layers](../../platform/ci/README.md#what-each-layer-catches).

| File | Flags | Allowed in | Why |
|---|---|---|---|
| [`outbound-http.yaml`](rules/outbound-http.yaml) | `fetch`, `axios`, `undici`, Node's `http`/`https` client calls, `requests`, `httpx`, `httpcore`, `urllib.request` and similar | `src/http/safe-client.*` | [ADR-009](../../docs/adr/ADR-009-outbound-http.md) |
| [`database-access.yaml`](rules/database-access.yaml) | SQL strings and database drivers | `src/db/` | [ADR-002](../../docs/adr/ADR-002-multi-tenancy.md) |
| [`authorization.yaml`](rules/authorization.yaml) | Decisions made on a role, scope or `isAdmin`-style flag | `src/auth/` | [ADR-003](../../docs/adr/ADR-003-authorization.md) |
| [`tenant-scoping.yaml`](rules/tenant-scoping.yaml) | SQL in `src/db/` that never mentions `org_id`; `findById(id)` outside `withOrganization(...)` | Migrations | [ADR-002](../../docs/adr/ADR-002-multi-tenancy.md) |
| [`templates.yaml`](rules/templates.yaml) | `safe`, `Markup`, and Jinja2 without autoescaping | Nowhere | [ADR-006](../../docs/adr/ADR-006-pdf-rendering.md) |

Tests are exempt from all of them. **The "Allowed in" paths are part of the rule:** if a paved road moves, update its rule in the same pull request.

## Run them

From the repository root, in PowerShell:

```powershell
docker run --rm -v "${PWD}:/src" semgrep/semgrep:1.90.0 semgrep scan --config=/src/security/semgrep/rules --metrics=off /src/app
```

## When a finding is wrong

Some tables have no single owner (ADR-002 lists them). Say why, on the line above:

```js
// nosemgrep: sql-without-organization -- currencies is shared reference data
```

If the same exception keeps coming up, fix the rule instead.

## What they can't see

- **Whether the scoping is correct.** SQL that mentions `org_id` passes, even if it compares it to the wrong value. Row-level security and the [authorization matrix](../test-plan/authorization-matrix.csv) tests cover that.
- **A missing check.** They flag a role check in the wrong place, not a route with no authorization at all.
- **Disguises.** SQL built from fragments, a lookup named something other than `...ById`, or a wrapper around a banned library.
- **The two static rules in the test plan** (TC-X.5 string-built SQL, TC-X.12 weak randomness). They aren't paved-road rules and still need writing.

## Verified (2026-12-26)

Tested with Semgrep 1.90.0 on throwaway JavaScript, TypeScript and Python samples, not on the service code:

- All 55 lines written to break a rule were **caught**, each by the intended rule.
- Correct code beside them (safe client, scoped lookups, inbound `http` server, English sentences starting with "Select" or "Update") gave **no findings**.
