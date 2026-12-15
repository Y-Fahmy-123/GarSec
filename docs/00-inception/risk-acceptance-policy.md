# Duebird — Risk Acceptance Policy

| | |
|---|---|
| Version | 1.0 |
| Owner | Youssef Fahmy — tech lead and AppSec engineer |
| Status | Approved at P0 kickoff (2026-12-15) |
| Last updated | 2026-12-15 |

## Purpose

Some security findings won't be fixed within their deadline, and some will be left in place deliberately. Risk acceptance turns that from a silent backlog item into a recorded business decision with an owner and an end date.

## Principles

1. **The business owns risk; AppSec advises.** AppSec rates the risk and recommends; it never accepts risk itself. If the person paid to raise risks could also wave them through, the record would mean nothing.
2. **Every acceptance expires.** An acceptance without an end date becomes permanent by default.
3. **The approver must be able to fund the fix.** Whoever accepts a risk must have the authority to schedule the work that removes it.
4. **Acceptance is not a fix.** Accepted risks still count in security metrics and stay visible in the register.

## Who can accept, and for how long

| Severity | Who can accept | Maximum duration | Renewals |
|---|---|---|---|
| Critical | Nobody. Only a temporary exception, signed by the engineering manager with AppSec agreeing, with a mitigation already in place | 7 days | None: fix or escalate |
| High | Engineering manager and product manager together, with AppSec's recommendation recorded | 30 days | One renewal; a second needs a different approver one level up |
| Medium | Engineering manager | 90 days | One renewal with new justification |
| Low | Tech lead | 180 days | Unlimited, each with justification |

The person who would have to do the fix can't be the only approver.

## Required fields

Every acceptance is an entry in [`../../security/risk-register.md`](../../security/risk-register.md) with these fields, all filled:

| Field | What it holds |
|---|---|
| ID | `RA-NNN`, never reused |
| Finding or requirement | Link to the finding, threat, or ASVS requirement |
| Severity | Per the bug bar, with the CVSS v4 score |
| Description | What could go wrong, in plain words |
| Reason for accepting | Why fixing now isn't the right call: cost, timing, low likelihood, or a business need |
| Compensating controls | What reduces the risk in the meantime, or "none" |
| Owner | The person responsible for the fix or the renewal decision |
| Approved by | Name and role, matching the table above |
| AppSec recommendation | Fix now, accept, or accept with conditions |
| Accepted on | Date |
| Expires on | Date, within the maximum duration |
| Status | Active, renewed, closed (fixed), or expired |

## At expiry

1. On the expiry date the entry's status becomes **expired** and the finding reopens at its original severity, with the deadline running from that day.
2. The owner either closes it (fixed), or requests a renewal with new justification under the rules above.
3. An expired entry nobody acts on within 7 days is escalated to the next approver level.

## Reviews

- Active entries are reviewed monthly, and whenever a related system changes.
- Any change that removes a compensating control voids the acceptance immediately.
