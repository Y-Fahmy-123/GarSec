# ADR-004: Celery on Redis for background jobs

| | |
|---|---|
| Status | Proposed; accepted once [spike 2](../02-design/spikes.md) passes |
| Date | 2026-12-17, revised 2026-12-22 |
| Author | Tech lead |
| Reviewers | AppSec ([review](../02-design/architecture-review.md), [meeting](../meetings/2026-12-22-p2-design-review.md)) |

## Context

Several tasks must not run inside an API request: rendering PDFs, calling the tax provider, delivering webhooks, sending reminders, building nightly reports, exports, and reconciliation. The API is Node.js; the worker is Python, because Playwright, Jinja2, and the reporting code are mature there.

## Decision

- **Celery** in the Python worker, with **Redis** as broker and result backend.
- **The API enqueues jobs with a small in-house publisher** that writes Celery's JSON message format. `celery-node` was dropped: no release since April 2022. Spike 2 proves the publisher; the fallback is a queue table in PostgreSQL.
- **Message format:** JSON only, pinned in `accept_content` and `result_accept_content`. Each job's arguments are validated against a schema. Arguments are IDs only, never tokens, links or secrets.
- **Links in messages:** the worker generates the token when it builds the email or SMS and stores only its hash. Pay links have their own table, so each message can carry its own link.
- **Every job is safe to run twice.** Refund jobs send the stored refund ID to the provider as the idempotency key and check its status before retrying. SMS jobs record the send before retrying.
- **Celery beat** schedules recurring jobs.
- **Retries:** exponential backoff, maximum 8 attempts for webhooks, 3 for everything else; failed jobs stay visible in the job dashboard.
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
