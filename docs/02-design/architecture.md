# Duebird — Architecture

| | |
|---|---|
| Version | 0.9 (draft for AppSec review) |
| Author | Tech lead |
| Reviewers | Youssef Fahmy (AppSec) |
| Status | **In review** |
| Last updated | 2026-12-17 |

This document describes how Duebird v1.0 is built. Each significant choice has its own architecture decision record (ADR) in [`../adr/`](../adr/); this page shows how the pieces fit.

## System context

Who and what Duebird talks to.

```mermaid
flowchart LR
  owner([Business owner / accountant / viewer])
  payer([Payer])
  staff([Duebird support staff])
  idp([Tenant identity provider])
  subgraph duebird [Duebird]
    sys[Duebird platform]
  end
  pay[Payment provider]
  tax[Tax provider]
  sms[SMS provider]
  mail[Email relay]
  hook([Customer webhook endpoints])

  owner -- "web app, public API" --> sys
  payer -- "invoice page, checkout redirect" --> sys
  staff -- "backoffice" --> sys
  sys -- "OIDC sign-in brokering" --> idp
  sys -- "checkout sessions, refunds" --> pay
  pay -- "signed payment events" --> sys
  sys -- "tax lookups" --> tax
  sys -- "reminder SMS" --> sms
  sys -- "invoice, invite, sign-in email" --> mail
  sys -- "signed event deliveries" --> hook
```

## Containers

```mermaid
flowchart TB
  browser([Browser])
  payerb([Payer browser])
  staffb([Staff browser])
  ext([Vendors and customer endpoints])

  subgraph edge [Edge]
    caddy[Caddy reverse proxy<br/>TLS termination]
  end

  subgraph app [Application network]
    spa[Web app<br/>React SPA, static]
    paypage[Payer pages<br/>static]
    api[API<br/>Express, Node.js 22]
    opa[OPA<br/>policy engine]
    worker[Worker<br/>Python, Celery<br/>incl. Chromium for PDFs]
    beat[Scheduler<br/>Celery beat]
    flower[Job dashboard<br/>Flower]
  end

  subgraph data [Data]
    pg[(PostgreSQL 16<br/>row-level security)]
    redis[(Redis 7<br/>sessions, rate limits, job broker)]
    minio[(MinIO<br/>object storage)]
    kc[Keycloak 26<br/>identity]
  end

  browser --> caddy
  payerb --> caddy
  staffb --> caddy
  caddy --> spa
  caddy --> paypage
  caddy --> api
  caddy --> kc
  caddy --> flower
  api --> opa
  api --> pg
  api --> redis
  api --> minio
  api --> kc
  beat --> redis
  redis --> worker
  worker --> pg
  worker --> minio
  worker --> ext
  api --> ext
```

| Container | Responsibility | Talks to | ADR |
|---|---|---|---|
| **Caddy** | TLS termination, routing by host (`app.`, `pay.`, `api.`, `auth.`, `jobs.duebird.test`), security headers | All public-facing containers | — |
| **Web app** | Browser UI for members; calls the API with the session cookie | API | — |
| **Payer pages** | Invoice view and checkout start for payers; no session | API (`/v1/pay/*`) | ADR-001 |
| **API** | REST API (`/v1`, `/internal/admin`), request validation against `api/openapi.yaml`, authorization through OPA, enqueues jobs | OPA, PostgreSQL, Redis, MinIO, Keycloak, payment provider | ADR-003, ADR-005, ADR-008 |
| **OPA** | Evaluates authorization policies written in Rego | — | ADR-003 |
| **Worker** | Background jobs: PDF rendering, tax lookup, webhook delivery, reminders (email and SMS), nightly reports, exports, daily reconciliation | PostgreSQL, MinIO, vendors, customer endpoints | ADR-004, ADR-006, ADR-009 |
| **Scheduler** | Triggers recurring jobs (reminders, nightly reports, reconciliation) | Redis | ADR-004 |
| **Job dashboard** | Flower UI for queued, running, and failed jobs | Redis | ADR-008 |
| **PostgreSQL** | System of record; tenant isolation by row-level security | — | ADR-002 |
| **Redis** | Sessions, rate-limit counters, Celery broker and results | — | ADR-004, ADR-005 |
| **MinIO** | Receipts, logos, PDFs, report outputs, exports | — | ADR-007 |
| **Keycloak** | Password sign-in, MFA, brokering of tenant identity providers | Tenant identity providers | ADR-005 |

Mock vendors (payment, tax, SMS) and Mailpit run beside these in the training environment; they're described in `docs/01-requirements/vendor-reviews.md`.

## Data model

Every tenant-owned table carries `org_id` and is protected by row-level security (ADR-002). Organizations have an internal sequential `id` used for joins and storage paths, and a public UUID used in the API.

| Table | Key columns | Notes |
|---|---|---|
| `organizations` | `id` (bigint), `public_id` (uuid), `name`, `plan`, `credit_balance`, `referral_code` | Credit balance in minor units |
| `users` | `id`, `keycloak_sub`, `email`, `display_name` | One row per person across all organizations |
| `memberships` | `org_id`, `user_id`, `role`, `mfa_deadline` | A user can belong to many organizations |
| `invites` | `org_id`, `email`, `role`, `token_hash`, `expires_at`, `accepted_at` | |
| `api_keys` | `org_id`, `prefix`, `key_hash`, `scopes[]`, `created_by`, `expires_at`, `revoked_at` | |
| `customers` | `org_id`, `name`, `email`, `phone`, `address`, `tax_id`, `credit_balance` | Personal data of payers |
| `invoices` | `org_id`, `customer_id`, `number`, `status`, `subtotal`, `tax`, `total`, `amount_paid`, `amount_credited`, `due_date`, `pay_token_hash`, `created_by` | |
| `line_items` | `org_id`, `invoice_id`, `description`, `quantity`, `unit_amount` | |
| `payments` | `org_id`, `invoice_id`, `provider_payment_id`, `amount`, `amount_refunded`, `currency`, `status` | |
| `refunds` | `org_id`, `payment_id`, `amount`, `status`, `idempotency_key`, `requested_by` | |
| `credit_notes` | `org_id`, `invoice_id`, `amount`, `reason`, `idempotency_key`, `created_by` | |
| `provider_events` | `event_id` (unique), `type`, `received_at`, `processed_at` | Idempotency for payment webhooks |
| `attachments` | `org_id`, `invoice_id`, `storage_key`, `display_name`, `content_type`, `size` | |
| `webhook_endpoints` | `org_id`, `url`, `events[]`, `secret_encrypted` | |
| `webhook_deliveries` | `org_id`, `endpoint_id`, `event`, `attempt`, `status`, `next_attempt_at` | |
| `reports` | `org_id`, `name`, `definition` (jsonb) | |
| `report_runs` | `org_id`, `report_id`, `storage_key`, `finished_at` | |
| `exports` | `org_id`, `dataset`, `status`, `storage_key`, `requested_by` | |
| `sms_usage` | `org_id`, `day`, `count` | Daily SMS limit |
| `referrals` | `referrer_org_id`, `referred_org_id`, `credited_at`, `credit_amount` | |
| `sso_configs` | `org_id`, `issuer`, `client_id`, `client_secret_encrypted`, `enforced` | |
| `sso_domains` | `org_id`, `domain`, `txt_token`, `status` | |
| `audit_events` | `org_id`, `actor_user_id`, `event`, `target`, `ip`, `at` | Insert-only for the application role |

### Database roles

| Role | Used by | Row-level security | Privileges |
|---|---|---|---|
| `duebird_migrator` | Migrations only | Owner | DDL |
| `duebird_api` | API | Enforced; the API sets `app.current_org` at the start of each transaction | Read and write on tenant tables; insert-only on `audit_events` |
| `duebird_worker` | Worker | See ADR-002 | Read and write on tenant tables |

## Main request path

1. Caddy terminates TLS and forwards to the API.
2. The API validates the request against the OpenAPI contract.
3. The session middleware loads the session from Redis (or verifies a bearer token).
4. The membership middleware resolves the caller's role in `orgId`.
5. The authorization middleware asks OPA whether the role may perform the operation (ADR-003).
6. The handler runs inside a transaction with `app.current_org` set, so row-level security applies.
7. Audit events are written in the same transaction; jobs are enqueued after commit.

## Environments

| Environment | Where | Notes |
|---|---|---|
| Local development | Docker Compose on a developer laptop | Hot reload; mock vendors |
| Staging | Compose stack on the company-in-a-box (P3) | Deployed by CI |
| Production | Compose stack on the company-in-a-box (P3) | Deployed by CI from `main` only |

## Decisions index

| ADR | Decision | Status |
|---|---|---|
| [ADR-001](../adr/ADR-001-no-card-data.md) | Duebird never handles card data | Accepted |
| [ADR-002](../adr/ADR-002-multi-tenancy.md) | Shared database with row-level security per tenant | Proposed |
| [ADR-003](../adr/ADR-003-authorization.md) | Authorization decisions in OPA | Proposed |
| [ADR-004](../adr/ADR-004-job-queue.md) | Celery on Redis for background jobs | Proposed |
| [ADR-005](../adr/ADR-005-identity-and-sessions.md) | Keycloak for identity; server-side sessions in Redis | Proposed |
| [ADR-006](../adr/ADR-006-pdf-rendering.md) | Headless Chromium in the worker for PDFs | Proposed |
| [ADR-007](../adr/ADR-007-file-storage.md) | MinIO with server-generated keys and pre-signed URLs | Proposed |
| [ADR-008](../adr/ADR-008-staff-backoffice.md) | Staff backoffice in the main API; impersonation | Proposed |
| [ADR-009](../adr/ADR-009-outbound-http.md) | One safe HTTP client for all outbound requests | Proposed |
