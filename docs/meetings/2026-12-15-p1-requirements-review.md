# P1 requirements review — 2026-12-15

> **Model answer.** Learning with GarSec? [Try it yourself](../../learn/p1/task-6-requirements-meeting.md) first.

| | |
|---|---|
| Attendees | Hazem Wael (product manager), Youssef Fahmy (tech lead and AppSec engineer) |
| Purpose | Agree stories, abuse cases, and sensitive-flow thresholds before design starts |
| Pre-read | `user-stories.md`, `sensitive-flows.md`, `api/openapi.yaml` drafts |

## Decisions

| # | Topic | AppSec proposed | Product manager's position | Outcome |
|---|---|---|---|---|
| 1 | Referral credit farming (AB-51) | Delay credit until the referred organization has paid at least one invoice from a customer outside its own members; cap credit per referrer per month; alert on clusters of referrals from one IP or email domain. | The referral program is a growth experiment for launch. Delaying the reward until a third party pays kills the "send your first invoice and you both win" message. Fraud is unproven; he'd rather see real data first. | **Rejected for v1.0.** No automated control. The growth lead reviews referral credit manually each week. Owner of the decision: Hazem. Revisit after one month of data. |
| 2 | Reminders used to harass non-customers (AB-45) | Require the recipient to have received an invoice from the organization before reminders can go to them; let recipients opt out. | Reminders only go to customers the organization created and invoiced; extra recipients are capped at 3. An opt-out flow is real work for a risk nobody has reported. | **Rejected for v1.0.** Covered for now by the 3-recipient cap and the daily SMS limit. An unsubscribe link will be added when email deliverability work starts. |
| 3 | Refund limits | 10 refunds per day per organization. | Accounting firms on the pilot handle month-end refund batches for 12 clients; 10 is too low. | **Changed to 20 per day, or more than 50% of 30-day revenue**, whichever comes first. Hazem agreed to the revenue-based trigger once the attack (a taken-over accountant account draining refunds) was described concretely. |
| 4 | MFA before refunds | MFA in the current session for any refund. | Agreed, since refunds are rare and money leaves the business. | **Kept.** |
| 5 | Logo by URL | Replace URL fetching with upload. | No objection; uploads are simpler for users too. | **Changed.** |
| 6 | SMS daily limit | 100 per organization per day. | The pilot's largest client sends about 150 reminders at month-end. | **Changed to 200**, with an alert to support at 80%. |

## Action items

| Owner | Action | Due |
|---|---|---|
| Youssef | Record decisions 1 and 2 against AB-51 and AB-45 in `user-stories.md` | 2026-12-15, done |
| Youssef | Update thresholds in `sensitive-flows.md` for decisions 3 and 6 | 2026-12-15, done |
| Hazem | Name the growth lead responsible for the weekly referral review | Before launch |
| Youssef | Carry AB-51 and AB-45 into the P2 threat model as known, unmitigated threats | Start of P2 |

## What this meeting showed

The product manager moved on every threshold where he was shown a concrete attack, and declined the two controls whose cost was clear but whose risk wasn't yet. Both rejected abuse cases stay visible: in the stories, in the sensitive-flows table, and as inputs to the threat model.
