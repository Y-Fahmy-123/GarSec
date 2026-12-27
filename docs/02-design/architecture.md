# Duebird — Architecture

| | |
|---|---|
| Version | 1.2 |
| Author | Tech lead |
| Reviewers | Youssef Fahmy (AppSec) |
| Status | Agreed at the [design review](../meetings/2026-12-22-p2-design-review.md) and [spike readout](../meetings/2026-12-23-p2-spike-readout.md) |
| Last updated | 2026-12-24 (file store and environments, P3) |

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
    worker[Workers: general and money<br/>Python, Celery]
    renderer[Renderer<br/>Chromium, no outbound network]
    beat[Scheduler<br/>Celery beat]
  end

  subgraph data [Data]
    pg[(PostgreSQL 16<br/>row-level security)]
    rsess[(Redis: sessions<br/>and rate limits)]
    rjobs[(Redis: jobs)]
    files[(RustFS<br/>file store)]
    kc[Keycloak 26<br/>customer, SSO and staff realms]
  end

  browser --> caddy
  payerb --> caddy
  staffb --> caddy
  caddy --> spa
  caddy --> paypage
  caddy --> api
  caddy --> kc
  caddy -- "files host,<br/>signed GET only" --> files
  api --> opa
  api --> pg
  api --> rsess
  api -- "enqueue" --> rjobs
  api --> files
  api --> kc
  beat --> rjobs
  rjobs --> worker
  worker -- "HTML in, PDF out" --> renderer
  worker --> pg
  worker --> files
  worker --> ext
  api --> ext
```

| Container | Responsibility | Talks to | ADR |
|---|---|---|---|
| **Caddy** | TLS termination, routing by host (`app.`, `pay.`, `api.`, `auth.`, `files.duebird.test`), security headers. Two doors: one for everyone, one for the staff network. Also serves the pages (`app/services/web`) | All public-facing containers | ADR-008 |
| **Web app** | Browser UI for members; calls the API with the session cookie | API | — |
| **Payer pages** | Invoice view and checkout start for payers; no session | API (`/v1/pay/*`) | ADR-001 |
| **API** | REST API (`/v1`, `/internal/admin`), request validation against `api/openapi.yaml`, authorization through OPA, enqueues jobs | OPA, PostgreSQL, both Redis instances, RustFS, Keycloak, payment provider | ADR-003, ADR-005, ADR-008 |
| **OPA** | Evaluates authorization policies written in Rego | — | ADR-003 |
| **General worker** | PDF assembly, tax lookup, webhook delivery, reminders (email and SMS), nightly reports, exports | PostgreSQL, Redis (jobs), RustFS, renderer, tax and SMS providers, email relay, customer endpoints | ADR-004, ADR-006, ADR-009 |
| **Money worker** | Refunds and daily reconciliation; the only worker with the payment provider's key | PostgreSQL, Redis (jobs), payment provider | ADR-004, ADR-009 |
| **Renderer** | Turns one HTML document into a PDF; holds no secrets | — | ADR-006 |
| **Scheduler** | Triggers recurring jobs (reminders, nightly reports, reconciliation) | Redis (jobs) | ADR-004 |
| **PostgreSQL** | System of record; tenant isolation by row-level security | — | ADR-002 |
| **Redis (sessions)** | Sessions and rate-limit counters; API only | — | ADR-004, ADR-005 |
| **Redis (jobs)** | Celery broker and results | — | ADR-004 |
| **Files gateway** | The `files.` host: forwards signed downloads to the file store and nothing else | RustFS | ADR-007, ADR-011 |
| **RustFS** | File store: receipts, logos, PDFs, report outputs, exports | — | ADR-007, ADR-011 |
| **Keycloak** | Password sign-in, MFA, brokering of tenant identity providers. Three realms: customers, tenant SSO, staff. Has its own database and role on the PostgreSQL server | Tenant identity providers | ADR-005 |

Mock vendors (payment, tax, SMS) and Mailpit run beside these in the training environment; they're described in `docs/01-requirements/vendor-reviews.md`.

## Data model

Every tenant-owned table carries `org_id` and is protected by row-level security (ADR-002). Organizations have an internal sequential `id` used for joins, and a public UUID used in the API and storage paths.

| Table | Key columns | Notes |
|---|---|---|
| `organizations` | `id` (bigint), `public_id` (uuid), `name`, `plan`, `credit_balance`, `referral_code` | Credit balance in minor units |
| `users` | `id`, `email`, `display_name` | One row per person across all organizations |
| `user_identities` | `user_id`, `realm`, `subject`, `provider`, `org_id` | How a person signs in. `org_id` is set for identities from a tenant's provider, and limits the session to that organization |
| `memberships` | `org_id`, `user_id`, `role`, `mfa_deadline` | A user can belong to many organizations |
| `invites` | `org_id`, `email`, `role`, `token_hash`, `expires_at`, `accepted_at` | |
| `api_keys` | `org_id`, `prefix`, `key_hash`, `scopes[]`, `created_by`, `last_used_at`, `expires_at`, `revoked_at` | The API can't read `key_hash`: a function compares it |
| `customers` | `org_id`, `name`, `email`, `phone`, `address`, `tax_id`, `credit_balance` | Personal data of payers |
| `invoices` | `org_id`, `customer_id`, `number`, `status`, `subtotal`, `tax`, `total`, `amount_paid`, `amount_credited`, `due_date`, `created_by` | |
| `invoice_sends` | `org_id`, `invoice_id`, `requested_by`, `recipient`, `status`, `next_attempt_at` | An authorized send. The job names this row, and the worker acts on it |
| `pay_links` | `org_id`, `invoice_id`, `send_id` or `reminder_message_id`, `token_hash`, `report_token_hash`, `created_at` | One per message sent; all stop working when the invoice is paid or void |
| `line_items` | `org_id`, `invoice_id`, `description`, `quantity`, `unit_amount` | |
| `payments` | `org_id`, `invoice_id`, `provider_payment_id`, `amount`, `currency`, `status` | What was given back is the sum of its `refunds` |
| `refunds` | `org_id`, `payment_id`, `public_id`, `amount`, `status`, `reason`, `requested_by`, `via_api_token`, `provider_refund_id`, `next_attempt_at` | An authorized refund. The job names this row, and `public_id` is the provider's idempotency key |
| `credit_notes` | `org_id`, `invoice_id`, `amount`, `customer_credit`, `reason`, `created_by` | `customer_credit` is the part that went to the customer's balance |
| `idempotency_keys` | `org_id`, `key` (unique per organization), `fingerprint`, `answer` | The first answer to a request that moves money. Never deleted: a forgotten key could move it again |
| `invoice_pdfs` | `org_id`, `invoice_id`, `public_id`, `status`, `next_attempt_at` | A request for a PDF, then the PDF. `public_id` is its name in the file store |
| `abuse_reports` | `org_id`, `pay_link_id`, `reason` | From the link in every invoice email |
| `checkout_sessions` | `org_id`, `invoice_id`, `provider_session_id`, `amount`, `currency`, `status` | At most one open per invoice; events must match it |
| `provider_events` | `event_id` (unique), `type`, `raw_body`, `signature`, `held_reason`, `received_at` | Runs each payment event once; the signed body is kept as evidence for 13 months |
| `reconciliation_runs`, `reconciliation_findings` | `run_date` (unique), `finished_at`; `kind`, `provider_payment_id` | One finished comparison a day, and its differences |
| `attachments` | `org_id`, `invoice_id`, `file_id`, `file_name`, `content_type`, `size`, `deleted_at` | `file_id` is random, and its name in the file store. `file_name` is for display |
| `webhook_endpoints` | `org_id`, `url`, `events[]`, `secret_salt`, `status`, `consecutive_failures` | The signing secret is made from the salt and a key outside the database, so it isn't stored at all |
| `webhook_deliveries` | `org_id`, `endpoint_id`, `public_id`, `event_type`, `data`, `attempts`, `status`, `last_error`, `next_attempt_at` | Added by triggers, with the change itself. `public_id` is the event's ID. No column can hold what an endpoint answered |
| `reminder_settings` | `org_id`, `enabled`, `days_after_due[]`, `channels[]` | The schedule |
| `reminders` | `org_id`, `invoice_id`, `requested_by` or `days_after_due` | Asked for by a person, or one step of the schedule, which happens once |
| `reminder_messages` | `org_id`, `reminder_id`, `channel`, `recipient`, `status`, `next_attempt_at` | One message to one person. The daily SMS limit counts these rows |
| `reports` | `org_id`, `name`, `definition` (jsonb), `updated_at` | Checked when it's saved, and again by the worker when it's used |
| `report_runs` | `org_id`, `report_id`, `public_id`, `status`, `next_attempt_at`, `finished_at` | `public_id` is the file's name in the file store. Output counts only if it was asked for after the report last changed |
| `exports` | `org_id`, `dataset`, `from_date`, `to_date`, `public_id`, `status`, `requested_by`, `api_key_id` | The same. The row outlives the file, as a record of who took what |
| `referrals` | `org_id` (the referrer), `referred_org_id` (unique), `credited_at`, `credit_amount` | Added by a trigger, with the credit, when the referred organization sends its first invoice |
| `sso_configs` | `org_id`, `issuer`, `client_id`, `client_secret_encrypted`, `enforced` | |
| `sso_domains` | `org_id`, `domain`, `txt_token`, `status` | |
| `audit_events` | `org_id`, `staff_id`, `staff_name`, `on_behalf_of`, `reason`, `event`, `target`, `ip`, `request_id`, `at` | What staff did. The API can add and read, and nobody can change or delete. `org_id` is empty for a search |

### Database roles

| Role | Used by | Row-level security | Privileges |
|---|---|---|---|
| `duebird_migrator` | Migrations only | Owner | DDL |
| `duebird_api` | API | Enforced; the API sets `app.current_org` at the start of each transaction | Read and write on tenant tables; insert-only on `audit_events` |
| `duebird_payments` | The API's payment event handler only, on its own connections | Enforced; `provider_events` has no single owner, so its policies name this role | The only role that adds payments or marks an invoice paid |
| `duebird_worker` | General worker | Enforced; one transaction per organization | Read and write on the tenant tables its jobs use; insert-only on `audit_events` |
| `duebird_reader` | General worker, only while it reads the rows of a report or an export (`SET LOCAL ROLE`). It can't log in | Enforced | Read-only on the columns that a report or export can hold. The worker's own role can't read customers' contact details |
| `duebird_recon` | Money worker | Enforced. A policy of its own lets it read every organization's `payments`, instead of `BYPASSRLS` | Read-only on `payments`, `refunds` and `provider_events`; counts a refund's attempts, and settles it through `settle_refund`; may delete events older than 13 months; writes its own runs and findings |

A trigger on `invoices` also limits which status each role may set, because a grant can't (T-MON-20).

Money that goes back moves through three functions that run as the tables' owner: `request_refund` and `issue_credit_note` for the API, `settle_refund` for the money worker. Each locks the payment or invoice, checks the amount and writes everything in one step. No service may write `refunds`, `credit_notes`, `amount_credited` or `credit_balance` itself.

Staff look across organizations through two functions only, a search and the list of jobs. Each records who looked in the same step.

Two more kinds of rows that no service may add itself: webhook deliveries, which triggers on `invoices`, `refunds` and `credit_notes` record, and scheduled reminders, which `plan_reminder` does. The general worker can only carry them out.

## Main request path

1. Caddy terminates TLS and forwards to the API.
2. The API validates the request against the OpenAPI contract.
3. The session middleware loads the session from Redis (or verifies a bearer token).
4. The membership middleware resolves the caller's role in `orgId`.
5. The authorization middleware asks OPA whether the role may perform the operation (ADR-003).
6. The handler runs inside a transaction with `app.current_org` set, so row-level security applies.
7. Audit events for successful actions are written in the same transaction; denied and failed attempts are written outside it, so a rollback can't erase them. Jobs are enqueued after commit.

## Environments

| Environment | Where | Notes |
|---|---|---|
| Local development | Docker Compose on a developer laptop | Hot reload; mock vendors |
| Staging | Kubernetes namespace `duebird-staging` | Deployed by CI. See [ADR-010](../adr/ADR-010-kubernetes.md) |
| Production | Kubernetes namespace `duebird-prod` | Deployed by CI from `main` only |

## Decisions index

| ADR | Decision | Status |
|---|---|---|
| [ADR-001](../adr/ADR-001-no-card-data.md) | Duebird never handles card data | Accepted |
| [ADR-002](../adr/ADR-002-multi-tenancy.md) | Shared database with row-level security per tenant | Accepted |
| [ADR-003](../adr/ADR-003-authorization.md) | Authorization decisions in OPA | Accepted |
| [ADR-004](../adr/ADR-004-job-queue.md) | Celery on Redis for background jobs | Accepted |
| [ADR-005](../adr/ADR-005-identity-and-sessions.md) | Keycloak for identity; server-side sessions in Redis | Accepted |
| [ADR-006](../adr/ADR-006-pdf-rendering.md) | Headless Chromium in its own container for PDFs | Accepted |
| [ADR-007](../adr/ADR-007-file-storage.md) | Server-generated file paths and pre-signed URLs | Accepted, partly replaced by ADR-011 |
| [ADR-008](../adr/ADR-008-staff-backoffice.md) | Staff backoffice in the main API; impersonation | Accepted |
| [ADR-009](../adr/ADR-009-outbound-http.md) | One safe HTTP client for all outbound requests | Accepted |
| [ADR-010](../adr/ADR-010-kubernetes.md) | Staging and production on Kubernetes | Proposed |
| [ADR-011](../adr/ADR-011-file-store.md) | RustFS as the file store; file type first in the path | Accepted |
