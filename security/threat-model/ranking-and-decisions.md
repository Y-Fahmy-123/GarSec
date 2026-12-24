# Ranking and decisions

> **Model answer.** Doing the exercises? Rank your own list first: [ranking guide](../../learn/p2/task-7-rank-and-decide.md).

## Result

| Area | Critical | High | Medium | Low | Total |
|---|---|---|---|---|---|
| [Tenant data](1-tenant-data.md) | 0 | 22 | 17 | 3 | 42 |
| [Money](2-money.md) | 1 | 20 | 7 | 1 | 29 |
| [Staff](3-staff.md) | 4 | 7 | 4 | 2 | 17 |
| [Identity](4-identity.md) | 1 | 17 | 9 | 3 | 30 |
| [Worker and queue](5-worker-queue.md) | 1 | 13 | 14 | 3 | 31 |
| **Total** | **7** | **79** | **51** | **12** | **149** |

Severity comes from the [bug bar](../../docs/00-inception/bug-bar.md), using the realistic worst result **if the control were missing**. It shows how much each control matters, not how unsafe the design is today.

More than half are High because of two rules we set in P0: anything that crosses from one organization to another is never downgraded, and anything that reaches a crown jewel starts at High. **When everything is High, severity can't tell you what to do first,** so the next section uses a second question.

## What to build first

Rank by *how much one control protects*, not by severity alone.

| Order | Control | Why first |
|---|---|---|
| 1 | Row-level security for every role, tested (ADR-002, SC-X.3) | Sits under every path to another organization's data |
| 2 | Authorization that denies on failure, with only contract paths served (SC-X.2, SC-X.15) | Everything else assumes that this check happened |
| 3 | Payment event checks (SC-PAY-2.1, SC-PAY-2.2) | The only message that creates money in Duebird's records |
| 4 | Jobs without authority of their own (SC-X.14, SC-X.13) | Stops a queue problem from becoming a money problem |
| 5 | Staff passkeys and a private admin console (SC-ADM-1.2, SC-ADM-1.3) | One account or one page would otherwise give up everything |
| 6 | Audit copy (SC-ORG-5.3) | Without it, no one can prove what happened when the others fail |

## The Critical ones

| Threat | What happens | Handled by |
|---|---|---|
| T-MON-03 | An attacker sends a forged "payment succeeded" event, and an unpaid invoice is marked paid | SC-PAY-2.1 |
| T-STF-01 | A support agent types a password and code into a fake sign-in page. The attacker uses them at once and reaches every organization | SC-ADM-1.2 |
| T-STF-02 | Keycloak's admin console answers on the public auth. host. One guessed or leaked admin password lets an attacker create a staff account | SC-ADM-1.3 |
| T-STF-04 | A customer calls a staff route with an ordinary session, because only the network rule protects it | SC-ADM-1.1, SC-X.15 |
| T-STF-16 | A customer names their organization with a script. It runs when an agent opens the page, using the agent's staff session | SC-WEB-1.2, P4 |
| T-IDN-18 | The signing key leaks, and the attacker creates tokens for every organization | V13.3.1, V11.1.1, P3 |
| T-WRK-04 | A message in Python's pickle format runs a command in the worker when it's read. Proved in spike 2 | SC-X.10 |

All seven are mitigated by design. None can be accepted under our policy.

## Decisions

| Decision | Count | Meaning here |
|---|---|---|
| Mitigate | 145 | A criterion, ADR or later phase handles it |
| Accept | 4 | In the [risk register](../risk-register.md) with an approver and an end date |

Two threats were **eliminated** earlier, so they aren't in the list: card data never enters Duebird (ADR-001), and logos are uploaded rather than fetched from a URL (P1). Eliminating is the best answer when the product allows it.

| Accepted | Threat | Severity | Approved by | Expires |
|---|---|---|---|---|
| [RA-003](../risk-register.md) | T-TEN-24, no malware scanning | Medium | Engineering manager | 2027-03-22 |
| [RA-004](../risk-register.md) | T-MON-09, credit note plus refund | High | Engineering and product managers. **AppSec recommended fixing it now** | 2027-01-22 |
| [RA-005](../risk-register.md) | T-MON-11, referral farming | Medium | Engineering manager | 2027-03-23 |
| [RA-006](../risk-register.md) | T-WRK-14, reminders to strangers | Low | Tech lead | 2027-06-21 |

## New requirements

23 criteria that P1 didn't have. Each is in [`user-stories.md`](../../docs/01-requirements/user-stories.md).

| Criterion | In short | Threats |
|---|---|---|
| SC-X.14 | A job acts only on a stored, authorized request | T-MON-15, T-MON-24, T-WRK-03, T-WRK-07, T-WRK-29 |
| SC-X.15 | Only paths in the contract are served, matched strictly | T-TEN-07, T-STF-04 |
| SC-X.16 | Tokens in URLs never reach the logs | T-TEN-05 |
| SC-X.17 | Limits on query time, page size and body size | T-TEN-06, T-TEN-19, T-TEN-25, T-TEN-28 |
| SC-X.18 | Money jobs run separately, with their own key | T-MON-17, T-MON-19, T-WRK-08, T-WRK-09, T-WRK-23, T-WRK-28 |
| SC-ORG-3.3 | Demoting an owner deals with the keys they made | T-TEN-10 |
| SC-ORG-5.3 | Audit events are copied out of the application's reach | T-TEN-26, T-STF-12, T-STF-17 |
| SC-AUTH-1.3 | Lockout is temporary | T-STF-15, T-IDN-07 |
| SC-AUTH-2.4 | A magic link names the account and needs a click | T-IDN-13, T-IDN-14 |
| SC-AUTH-3.4 | New session ID at sign-in, MFA and impersonation | T-STF-09, T-IDN-10 |
| SC-AUTH-3.5 | Fresh MFA for SSO settings, keys and new owners | T-IDN-19 |
| SC-SSO-1.5 | One organization per domain, rechecked weekly | T-IDN-20 |
| SC-SSO-1.6 | What "enforce SSO" means for each kind of member | T-IDN-15, T-IDN-24 |
| SC-INV-2.2 | Limits on fake-company invoices | T-WRK-15 |
| SC-PAY-1.3 | One open checkout; late payments are held | T-MON-06 |
| SC-PAY-2.3 | Signed payment events are kept as evidence | T-MON-02 |
| SC-PAY-3.2 | An alert when reconciliation doesn't run | T-MON-18, T-WRK-01 |
| SC-CRN-1.3 | Everything given back is checked together (accepted as RA-004) | T-MON-09 |
| SC-RFD-1.4 | Refunds with API tokens have their own low limit | T-MON-29 |
| SC-WHK-1.3 | Webhook responses are never shown | T-WRK-27 |
| SC-ADM-1.2 | Staff use passkeys | T-STF-01, T-STF-15 |
| SC-ADM-1.3 | Keycloak's admin console isn't public | T-STF-02 |
| SC-ADM-3.3 | The dashboard can't act and hides error text | T-STF-10, T-STF-11, T-WRK-10 |

## Passed to later phases

| Phase | Threats |
|---|---|
| P3 platform | T-TEN-27, T-IDN-18, T-IDN-23, T-WRK-13 |
| P4 implementation | T-STF-14, T-STF-16 |
| P7 operations | T-TEN-39, T-STF-05, T-WRK-01 |

## Did we do a good job?

Checks run on the finished model:

- **Every cell is answered.** 214 cells across five diagrams: each has a threat or a written reason.
- **Every abuse case has a threat.** All 65 map to one. The first version missed 14 criteria from P1, such as leaked invites and amounts that overflow. This check found them.
- **Every reference exists.** Each criterion, ADR, risk and ASVS number was looked up by a script.

Problems it found in our own work:

1. **Two requirements disagreed.** One place capped credit notes at the *outstanding* balance, another at the *invoice total*. The double payout (T-MON-09) lives in that gap. The product manager confirmed that credit on paid invoices is wanted.
2. **Two risks were accepted without being recorded.** AB-45 and AB-51 were rejected in P1, but never reached the risk register, and one had the wrong approver.
3. **Our design meeting's compromise was unsafe.** Spike 4 broke it (T-IDN-05).

4. **Refunds with an API key skipped the MFA rule** (T-MON-29). Writing the [test plan](../test-plan/README.md) found it, not the threat model: a key has no session, so "MFA in the current session" had no meaning for it.

**Not done:** a review by someone who didn't write the model. One person's blind spots are in every part of it. If you do these exercises and find a threat that isn't here, you've done that review. Please open an issue.
