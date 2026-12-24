# Duebird — Bug Bar

> **Model answer.** Learning with GarSec? [Try it yourself](../../learn/p0/task-5-rate-and-accept.md) first.

| | |
|---|---|
| Version | 1.0 |
| Owner | Youssef Fahmy — tech lead and AppSec engineer |
| Status | Approved at P0 kickoff (2026-12-15) |
| Last updated | 2026-12-15 |

## What this is

A bug bar defines in advance how severe a security bug is and how fast it must be fixed. It's written before any bug exists so that severity is decided by rules, not by who argues hardest when a deadline is close.

## How severity is decided

1. **Record the CVSS v4 base score** as an input. It describes the technical shape of the bug consistently, but it knows nothing about Duebird's business.
2. **Apply the severity definitions below.** The definition that matches the realistic worst outcome sets the severity.
3. **Apply the floor and modifiers.**
4. **Record the reasoning** in the finding. A severity that differs from the CVSS rating by more than one level needs a sentence explaining why.

The bug bar decides the final severity, not CVSS. CVSS rates an unauthenticated read of public marketing pages and an authenticated read of another tenant's invoices too similarly for a multi-tenant product.

## Severity definitions

| Severity | Definition | Duebird examples |
|---|---|---|
| **Critical** | Compromise of many tenants, of money movement at scale, or of production itself, with little or no access needed | Reading or changing any tenant's data from the internet; running code on API or worker servers; marking invoices paid or issuing refunds without a real payment; pushing code to production without review |
| **High** | Compromise of one other tenant or user, direct financial loss, or a crown jewel reached with some access needed | A logged-in user reading another tenant's invoices; taking over another user's account; extracting a signing secret or API key; a refund flow that pays out more than was paid |
| **Medium** | Limited data exposure, abuse that costs money or reputation, or a weakness that becomes High when chained | A viewer performing an accountant-only action inside their own tenant; unthrottled SMS sending; stored XSS that needs a victim in the same tenant; verbose errors leaking internal hostnames |
| **Low** | Defence-in-depth gaps with no direct impact on their own | A missing security header with no exploitable path; software versions disclosed in headers; weak but unexploitable token entropy margins |
| **Informational** | Hardening suggestions, not vulnerabilities | Tighter cookie scope than required; logging improvements |

## Floor and modifiers

- **Crown jewel floor:** any finding that reaches a crown jewel from `data-classification.md` (money movement, tenant isolation, credentials and secrets, the pipeline, audit trail integrity) is at least **High**, whatever its CVSS score.
- **Crossing a tenant boundary:** never downgraded because the attacker needs an account. Anyone can sign up for a Duebird account.
- **Requires staff access:** downgrade one level, unless the result reaches every tenant.
- **Chains:** a chain is rated by its end result. Each link is rated on its own too, and the link that breaks the chain most cheaply gets fixed first.
- **Exploited in the wild, or a public exploit exists:** upgrade one level.

## Fix deadlines

Deadlines run from when the finding is confirmed, in calendar days.

| Severity | Deadline in production | Blocks a release? | Can be risk-accepted? |
|---|---|---|---|
| Critical | Mitigate within 24 hours, fix within 3 days | Yes | No (only a 7-day exception with a mitigation in place) |
| High | 14 days | Yes | Yes, by engineering manager and product manager together, up to 30 days |
| Medium | 45 days | No, but must have a ticket with an owner | Yes, by engineering manager, up to 90 days |
| Low | 90 days | No | Yes, by tech lead, up to 180 days |
| Informational | No deadline | No | Not needed |

Who may accept which risk, and for how long, is set by [`risk-acceptance-policy.md`](risk-acceptance-policy.md).

## Who decides

- **AppSec rates every finding.** The developer or reporter can propose a severity.
- **Disputes go to the engineering manager**, who decides in writing. Downgrades need a reason recorded on the finding.
- **Severity doesn't change because a fix is hard.** Difficulty affects the plan, through risk acceptance, not the rating.

## Note for the training edition

Duebird's training edition keeps deliberately planted bugs live. Each one is still rated with this bar, so the docs show what its severity would be in a real company.
