# Security test plan — Duebird v1.0

| | |
|---|---|
| Version | 1.0 |
| Date | 2026-12-24 |
| Owner | AppSec |
| Status | Ready for P3 and P4. No test exists yet; the code doesn't either |

> **Learning with this?** Write your own plan first: [test plan guide](../../learn/p2/task-9-security-test-plan.md).

The threat model says what could go wrong. This plan says **how we'll know it doesn't**: which test proves each requirement, when it runs, and what happens when it fails.

| File | Holds |
|---|---|
| This page | Rules, levels, gates, manual testing |
| [`test-cases.md`](test-cases.md) | 116 tests: 103 for security criteria, 13 for design decisions |
| [`test-cases.csv`](test-cases.csv) | The same list with threat IDs, for tracking |
| [`authorization-matrix.csv`](authorization-matrix.csv) | The expected answer for every organization operation and every kind of caller |

## Rules

1. **Every security criterion has a test with the same number.** `TC-RFD-1.1` checks `SC-RFD-1.1`. This is what the [Definition of Done](../../docs/00-inception/security-definition-of-done.md) asks for in check 5.
2. **Every test must have failed once.** Its "Prove it" column names a change that must break it. The author makes that change, sees the test fail, and links the failed run in the pull request.
3. **Check the result, not only the status code.** After a refused request, look at the database: nothing may have changed.
4. **Expected answers come from the documents, never from the code.** A test that copies what the code does today will also copy its bugs.
5. **A failing security test is never skipped or deleted.** It's fixed, or the risk is accepted in the [register](../risk-register.md).

Rules 2 and 3 come from the spikes. Twice, a test reported "attack refused" when the service wasn't even running.

## Where tests run

| Level | What it is | Runs | Tests | Built in | If it fails |
|---|---|---|---|---|---|
| Unit | One function | Every pull request | 2 | P4 | Can't merge |
| Integration | Real API, workers, PostgreSQL, Redis, Keycloak and OPA in containers | Every pull request | 96 | P4 | Can't merge |
| Static rule | Pattern search in the code | Every pull request | 2 | P4 | Can't merge |
| Configuration | Settings of containers, edge and Keycloak | When configuration changes | 7 | P3 | Can't merge |
| Staging | The whole system through the edge | Every night | 6 | P5 | Blocks the next release |
| Operations | Production routines | On a schedule | 3 | P7 | Raises an alert |

**Why so much integration testing?** Duebird's serious bugs are about two parts disagreeing: the API and the database, or the API and the worker. A unit test with a fake database can't see row-level security, so it would pass while tenants leak.

If the integration suite becomes too slow for every pull request, keep Critical and High tests there and move the rest to the nightly run. Don't remove them.

## The authorization matrix

Broken access control is Duebird's biggest risk, and it's too large to test from memory. The matrix is **generated from the API contract**: 51 operations inside an organization × 13 kinds of caller = **663 expected answers**.

| Caller | Expected |
|---|---|
| Owner, accountant, viewer | As `x-roles` in the contract |
| Owner whose MFA check is 11 minutes old | `401 mfa_required` on SSO settings and new API keys |
| Owner of another organization | 404 |
| A member of both organizations, signed in through **the other one's** provider | 404 |
| Removed member with an old session | 401 |
| API token with the right scope, the wrong scope, or from another organization | Allowed, 404, 404. On operations with no scope: 401 |
| Staff member impersonating an owner | May read; 404 on every change |
| Staff member not impersonating, or nobody | 401 |

**Two more columns matter as much as the roles:**

- `foreign_id_in_path`: the caller uses their *own* organization in the path, but another organization's object ID. Expected: 404.
- `foreign_id_in_body`: the same, with IDs inside the request. For lists, put the foreign ID **first, in the middle and last**.

Three cases the table can't show:

- `updateMember` needs recent MFA only when it makes someone an owner.
- A viewer needs MFA for `createExport` and `getExport`.
- Operations outside an organization (sign-in, pay pages, staff routes) have their own tests: TC-AUTH, TC-PAY and TC-ADM.

**Rule for P4:** the test reads the CSV and fails if an operation in the contract has no row. A new endpoint therefore can't be merged untested.

## Test data

Every integration test starts from the same small world:

| | |
|---|---|
| **Organizations** | *Nile Design* (A) and *Delta Foods* (B), with similar-looking invoices, so a leak is easy to notice |
| **People** | An owner, accountant and viewer in each; *Mona*, an accountant in both; one removed member; two staff members |
| **Sign-in** | One identity provider for each organization, run by the tests |
| **Outside services** | Mock payment, tax and SMS vendors that can lie, be slow or go down |
| **Time** | A clock that tests can move, for limits such as 15 minutes or 30 days |

No real names, cards or secrets. Each run creates its data and deletes it.

## Tools

Proposed by AppSec. The tech lead confirms them in P3 and P4.

| Need | Tool |
|---|---|
| Unit and integration tests | Vitest for the API, pytest for the workers, real services in containers |
| Pattern rules | Semgrep |
| Requests nobody thought of | Schemathesis, driven by the API contract |
| Scanning the running site | OWASP ZAP |
| Pages, headers and stored scripts | Playwright |

Schemathesis and ZAP find crashes, undeclared fields and missing headers. **They won't find an accountant refunding too much,** because nothing in the response looks wrong. Those need the tests in this plan.

## Manual testing in P5

Some questions need a person. The tester gets the threat model, accounts for every role, and the source code.

| ID | Session | Start from | Goal |
|---|---|---|---|
| M-01 | Money | AT-1, AT-2 | Get more money out than went in, using only allowed actions |
| M-02 | Between organizations | AT-4 | Read one record of another organization by any route |
| M-03 | Identity | AT-5 | Keep access after being removed; reach further than your provider should let you |
| M-04 | Background jobs | T-WRK, T-MON | Make a worker do something nobody asked for |
| M-05 | Staff tools | AT-6 | Do something as staff that the audit log doesn't show correctly |
| M-06 | Business abuse | AT-3 | Farm credit, spam strangers, or run up costs without breaking a rule |

Each session ends with notes on what was tried, including what didn't work. A finding becomes an automated test before it's closed.

## Known gaps

Accepted risks aren't forgotten. Two tests record today's unsafe behaviour and **fail the build on the day the acceptance ends**.

| Risk | Test | Build fails after |
|---|---|---|
| RA-003, no malware scanning | TC-ATT-1.4 | 2027-03-22 |
| RA-004, credit note plus refund | TC-CRN-1.3 | 2027-01-22 |

RA-005 (referral farming) and RA-006 (reminders to strangers) have no pass or fail. Session M-06 looks at them.

## Ready for release when

- [ ] Every Critical and High test passes, and each has failed once on purpose.
- [ ] The matrix covers every operation in the contract.
- [ ] All six manual sessions are done.
- [ ] No open Critical or High finding without an unexpired acceptance.

## Not covered here

- **The delivery pipeline:** its threat model and tests come in P3.
- **Load testing:** limits are tested, but not how many users Duebird can serve.
- **The ASVS requirements** outside our criteria. P5 checks those with the [baseline](../../docs/00-inception/asvs-baseline.md).

## What writing this plan found

Trying to write a clear pass or fail for each requirement exposed problems that reading hadn't:

| Problem | Fixed by |
|---|---|
| **Refunds with an API key skipped MFA.** The rule said "MFA in the current session", and a key has no session | New criterion SC-RFD-1.4 and threat T-MON-29 |
| 26 operations accepted API tokens although no scope exists for them, including SSO settings and role changes | Corrected in the contract |
| Three requirements from the threat model needed something the contract didn't have | Added `previewMagicLink`, `reportAbuse` and `keepApiKeyIds` |
| Two criteria said "403 or 404", which can't be tested | One rule: 401 for a missing or wrong kind of credential, 404 for everything a signed-in caller may not see |
| SC-PDF-1.3 still allowed the renderer some network access, against ADR-006 | Now none |
