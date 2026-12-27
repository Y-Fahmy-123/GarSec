# Duebird — Sensitive Business Flows and Rate Limits

> **Model answer.** Learning with GarSec? [Try it yourself](../../learn/p1/task-4-set-limits.md) first.

| | |
|---|---|
| Version | 1.0 |
| Owner | Hazem Wael (product manager) for thresholds; Youssef Fahmy (AppSec) for controls |
| Status | Approved at P1 requirements review (2026-12-15) |
| Last updated | 2026-12-23 |

A sensitive business flow is one where every single request can be legitimate, yet many of them together cause harm: money lost, costs run up, or a feature abused at scale. Scanners can't find abuse of these flows, because nothing is technically broken. The only defence is a limit somebody decided on in advance, which is why the product manager sets these thresholds and AppSec designs the controls.

## Rate-limit classes

Every operation in `api/openapi.yaml` names one of these classes in `x-rate-limit-class`. Limits key on the authenticated organization or user; for anonymous endpoints they key on the client IP taken from the edge proxy only, never from a header the client controls.

| Class | Keyed on | Limit | Used for |
|---|---|---|---|
| `public-auth` | IP and target email or token | 10 per minute per IP; 5 per hour per email | Signup, magic links, invite acceptance, token exchange, payer pages |
| `standard` | User | 300 per minute | Ordinary reads and writes |
| `sensitive` | Organization | 30 per hour | Invites, role changes, SSO changes, API key creation, sending and voiding invoices, bulk actions |
| `money` | Organization | Per-flow limits below | Refunds and credit notes |
| `costly` | Organization | Per-flow limits below | SMS and manual reminders |
| `expensive` | Organization | 10 per hour | Uploads and exports |
| `webhook-in` | Source | 600 per minute | Payment provider notifications |

## Flows and thresholds

| Flow | Harm if abused | Threshold agreed | Control | On breach |
|---|---|---|---|---|
| **Refunds** | Money leaves Duebird's customers' accounts | 20 refunds or refunds totalling more than 50% of the organization's last-30-day revenue, per day | Hard limit at the threshold; MFA in the current session; idempotency keys; 5 a day with API tokens, which can't do MFA (SC-RFD-1.4) | Block further refunds for 24 hours; alert the owner and Duebird support |
| **Credit notes** | Customer balances inflated, revenue written off | 50 per day per organization | Hard limit; credit notes never total more than the invoice (see RA-004 for what this doesn't cover) | Block; alert the owner |
| **Payment confirmation** | Invoices marked paid without payment | Any event that fails signature, timestamp, or amount checks | Rejection (ADR-001) | Alert Duebird engineering on the first failure |
| **SMS reminders** | Duebird's SMS bill | 200 SMS per organization per day; 3 extra recipients per reminder | Hard limit counted per organization | Refuse SMS for the rest of the day; email still works; alert support at 80% |
| **Signups** | Fake organizations, spam, referral fraud | 5 signups per IP per hour | `public-auth` limit; email verification before anything is created | Refuse; alert at 50 signups per hour platform-wide |
| **Invites** | Spam sent from Duebird's mail domain | 30 per organization per hour | `sensitive` limit | Refuse; alert support |
| **Magic-link requests** | Email bombing, token guessing | 5 per email per hour | `public-auth` limit | Refuse silently with the same response |
| **Exports** | Bulk data extraction from a compromised account | 10 per organization per hour | `expensive` limit; viewers need MFA | Refuse; log as a security event |
| **API key creation** | Persistence after account compromise | 10 per organization per day | `sensitive` limit | Refuse; alert the owner |
| **Referral credit** | Credit farmed with self-made organizations | **No automated control in v1.0** | Weekly manual review of referral credit by the growth lead | See decision 1 of the P1 requirements review, and RA-005 |

**Built so far (sprint 5):** for refunds, 20 a day and 5 with API tokens; for credit notes, 50 a day. A day is the last 24 hours. The owners get an email when the last allowed one is used, and every refusal raises an alert. **The 50% of revenue limit isn't built.** Taken literally, it stops an organization with one recent payment from refunding it in full. The product manager needs to decide what applies to small organizations first.

**Added in sprint 6:** 200 text messages in 24 hours for each organization, whether a person or the schedule sends them. A request that doesn't fit in what is left sends nothing, and email still works. Support gets an alert at 160 and at every refusal. Two numbers that this document didn't have: **300 manual reminders an hour** (`costly`), so the daily limit stays reachable at month-end, and extra recipients count towards the 20 addresses a new organization may write to in a day (SC-INV-2.2, as RA-006 assumes). Uploads are limited to 10 an hour (`expensive`).

**Added in sprint 7:** 10 new API keys in 24 hours for each organization, with an email to the owners whenever one is refused. Exports and uploads share the 10 an hour (`expensive`). Three numbers that this document didn't have: 50 active API keys, 50 saved reports, and 20 MB for one report or export. `issueToken` is limited by address only: 5 an hour for each key would stop an integration that runs more than one process.

**Added in sprint 8:** a referral earns USD 10.00 of credit, once for each referred organization, when it sends its first invoice. Staff can start 30 impersonations an hour each (`sensitive`, counted for the person, because staff belong to no organization). Signing in with a browser is `public-auth`, and takes two of the 10 requests a minute that an address has.

## Rules that apply to every flow

- Limits are enforced on the server and checked inside the same transaction as the action they limit, so parallel requests can't slip past them.
- A limit that triggers is logged as a security event with the organization, the user, and the count.
- Thresholds are reviewed after the first month of production data.
