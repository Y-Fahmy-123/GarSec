# ADR-004: Celery on Redis for background jobs

| | |
|---|---|
| Status | Proposed |
| Date | 2026-12-17 |
| Author | Tech lead |
| Reviewers | AppSec |

## Context

Several tasks must not run inside an API request: rendering PDFs, calling the tax provider, delivering webhooks, sending reminders, building nightly reports, exports, and reconciliation. The API is Node.js; the worker is Python, because Playwright, Jinja2, and the reporting code are mature there.

## Decision

- **Celery** in the Python worker, with **Redis** as broker and result backend.
- **The API enqueues jobs with `celery-node`**, which speaks the Celery message protocol.
- **Message format:** JSON. Job arguments are IDs plus the minimum data a job needs.
- **Celery beat** schedules recurring jobs.
- **Retries:** exponential backoff, maximum 8 attempts for webhooks, 3 for everything else; failed jobs stay visible in the job dashboard.
- **Redis access:** Redis runs without a password. It listens only on the private Docker network, which no host port or outside caller can reach, and RA-001 already covers traffic on that network.

## Alternatives considered

| Option | Why not |
|---|---|
| BullMQ | Node only; the worker is Python |
| RabbitMQ | More robust delivery guarantees, but another stateful service on a 16 GB laptop |
| Postgres-backed queue | Fewer moving parts, but no mature cross-language option |

## Consequences

- Two languages share one queue through the Celery protocol.
- Redis does triple duty (sessions, rate limits, jobs), so its availability matters more.
- No credentials to manage for Redis.
