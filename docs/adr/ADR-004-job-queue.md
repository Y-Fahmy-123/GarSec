# ADR-004: Celery on Redis for background jobs

| | |
|---|---|
| Status | Accepted after [spike 2](../02-design/spike-results/spike-2.md) |
| Date | 2026-12-17, revised 2026-12-22 and 2026-12-23 |
| Author | Tech lead |
| Reviewers | AppSec ([review](../02-design/architecture-review.md), [meeting](../meetings/2026-12-22-p2-design-review.md)) |

## Context

Several tasks must not run inside an API request: rendering PDFs, calling the tax provider, delivering webhooks, sending reminders, building nightly reports, exports, and reconciliation. The API is Node.js; the worker is Python, because Playwright, Jinja2, and the reporting code are mature there.

## Decision

- **Celery** in the Python worker, with **Redis** as broker and result backend.
- **The API enqueues jobs with a small in-house publisher** that writes Celery's JSON message format. `celery-node` was dropped: no release since April 2022. Spike 2 proved it: 41 lines, with one maintained dependency.
- **Message format:** JSON only, pinned in `accept_content` and `result_accept_content`. Each job's arguments are validated against a schema. Arguments are IDs only, never tokens, links or secrets.
- **A job carries no authority.** It names a database row that records a request the API already authorized. The worker acts from that row and its state, never from the job's arguments (SC-X.14).
- **Celery's remote control is off,** so nobody can stop workers or cancel jobs through Redis.
- **Two worker processes from the same image.** `worker-money` handles refunds and reconciliation, and is the only one with the payment provider's key. `worker-general` handles the rest. Each has its own queue and Redis user (SC-X.18).
- **Links in messages:** the worker generates the token when it builds the email or SMS and stores only its hash. Pay links have their own table, so each message can carry its own link.
- **Every job is safe to run twice.** Refund jobs send the stored refund ID to the provider as the idempotency key and check its status before retrying. SMS jobs record the send before retrying.
- **Celery beat** schedules recurring jobs.
- **Retries:** exponential backoff, maximum 8 attempts for webhooks, 3 for everything else; failed jobs stay visible in the job dashboard.
- **Long waits live in the database,** in `webhook_deliveries.next_attempt_at`, and the scheduler picks up what's due. No job is delayed longer than 5 minutes: the visibility timeout is 15 minutes, and spike 2 showed that a job delayed beyond it runs twice. Every job has a hard limit of 5 minutes.
- **Stored results** hold the error type only, and expire after 24 hours.
- **Two Redis instances:** `redis-sessions` (sessions and rate limits, API only) and `redis-jobs` (broker and results).
- **Redis access:** every service has its own ACL user, limited to the keys and commands it needs. This keeps RA-001's condition that every service authenticates its clients.

## Alternatives considered

| Option | Why not |
|---|---|
| BullMQ | Node only; the worker is Python |
| RabbitMQ | More robust delivery guarantees, but another stateful service on a 16 GB laptop |
| Postgres-backed queue | Fewer moving parts, but no mature cross-language option |

## Consequences

- Two languages share one queue through the Celery protocol.
- A flood of jobs can't sign users out, and the worker can't read sessions.
- One Redis credential per service to manage.
- We own a small publisher and must test it against each Celery upgrade.

## Changed after review

- Redis requires authentication and is split in two (004-F1, F3).
- Jobs are safe to repeat (004-F2).
- Tokens never travel in job arguments (004-F4).
- `celery-node` replaced (004-F5); JSON pinned (004-F6).

**After the spike and threat model (2026-12-23)**

- Remote control off; long waits moved to the database; error details not stored (spike 2).
- Jobs carry no authority, and money work is separated (threat model: T-WRK-03, T-WRK-08, T-WRK-09).

**When it was built (sprint 3, 2026-12-26)**

- No result backend yet: nothing reads results, so none are stored. Add it with the job dashboard, with the rule above.
- A failed send isn't retried by Celery. `invoice_sends.next_attempt_at` holds the time, and a sweep every minute picks up what's due, what was lost and what was cut off.
- Email can't be made exactly-once. A send is marked before the message leaves, so a crash can lose an email but never repeat one. The send is then marked uncertain, and a person can send it again.
- The scheduler is a third process with its own Redis user, which can only add jobs. It asks for reconciliation every hour, and the job does it once a day, so an outage at the wrong hour doesn't cost a day.
- Each worker keeps its unacknowledged jobs under its own Redis keys. Celery's default is one shared set, where either worker could have changed the other's.
- The API may add to the `general` queue only.

**Refunds (sprint 5, 2026-12-27)**

- **The API doesn't queue refunds.** It still may not add to the `money` queue. Every 15 seconds the scheduler asks `worker-money` for a sweep, which finds new rows and those without an answer. So a refund waits up to 15 seconds, and a stolen API password for Redis can't start one.
- **The idempotency key is the refund's ID, not the payment's.** Two partial refunds of one payment would share the payment's ID, and the provider would treat the second as a repeat and never pay it.
- **Refunds have no maximum number of attempts.** Without an answer nobody knows whether the money moved, so giving up would be a guess, and would free the amount to be refunded again. The refund stays pending. Attempts go from 2 minutes to an hour apart, each first asks what became of the earlier ones, and from the third on they raise an alert.
- **A refund only fails when the provider says so:** the status `failed`, or a 422. A person then gets an alert.
- **Refund events from the provider are still held for a person.** `worker-money` asks for the outcome itself. A real provider would send an event for each refund, so handling them comes before connecting one.

**Webhooks and reminders (sprint 6, 2026-12-27)**

- **Triggers record webhook events,** in the transaction that changes the invoice, refund or credit note. Three database roles make such changes, and none of them needs a right on the webhook tables. The code that moves money didn't change.
- **Every 15 seconds a sweep hands out what is due.** No service queues deliveries. An organization never has more than 10 in the queue, so its slow endpoints can't hold up everyone else (T-WRK-09). An attempt gets 5 seconds instead of the client's usual 10, for the same reason.
- **8 attempts, over about two days:** after 1, 4, 16, 64, 256 and 1,024 minutes, then a day. Each has the same event ID and body, and a new timestamp and signature.
- **An SMS that got no clear answer isn't sent again right away.** Ten minutes later the worker asks the provider whether it arrived, and sends it again only if it didn't. The old pay link keeps working, because it may be on someone's phone.
- **A reminder from the schedule is made once for each step,** by a unique index. A step counts for 3 days, so an outage is made up for, and turning the schedule on doesn't write to everyone who was ever late.

**Reports and exports (sprint 7, 2026-12-27)**

- **A report runs when it's saved, and once a night** between 01:00 and 05:00 UTC. The database adds the nightly runs, so two schedulers still make one.
- **The worker checks a saved definition again before it uses it.** It may be months old, or changed by something other than the API (T-WRK-20).
- **Queries run as `duebird_reader`,** a role that only reads. The worker's own role couldn't read customers' email addresses and phone numbers before, and still can't.
- A file has at most 20 MB, because the worker holds it in memory. One that would be larger fails, with an alert. For an export, a shorter period helps.
**Job dashboard (sprint 8, 2026-12-27)**

- **It reads the database, not Celery.** See ADR-008. So there's still no result backend, and events and remote control stay off.
