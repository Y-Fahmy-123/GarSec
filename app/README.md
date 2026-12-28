# app — the Duebird product

The invoicing SaaS, built across the P4 sprints. This is the **foundation**: a
minimal API that exists to prove the pipeline (commit → build → deploy to
staging by digest). Real features arrive sprint by sprint.

- [`CLAUDE.md`](CLAUDE.md) — how the team codes. The paved-road rules every feature follows.
- `services/api` — the API service (Node 22, Express). `/healthz` and `/` (the running build), plus sprint 1: signup, memberships and roles, invites, and single sign-on settings, and sprint 2: customers and invoices (drafts, search, bulk actions, voiding), sprint 3: sending invoices, pay links, checkout and payment events, sprint 4: logos and invoice PDFs, sprint 5: refunds and credit notes, sprint 6: attachments, webhook endpoints and reminders, sprint 7: saved reports, exports, API keys and their tokens, and sprint 8: the staff back office, sign-in with a browser, and plans and referrals.
- [`services/worker`](services/worker/) — background jobs in Python: `worker-general` sends invoices and reminders, asks for tax, makes PDFs, reports and exports, and delivers webhooks, `worker-money` makes refunds and reconciles payments, and a scheduler.
- [`services/web`](services/web/) — the edge and the pages: the web app's shell, the payer's and report pages, and the staff page.
- [`services/renderer`](services/renderer/) — HTML in, PDF out, with no secrets and no network.
- [`thirdparty/payment-provider`](thirdparty/payment-provider/) — a mock payment provider. No cards, no money. [`tax-provider`](thirdparty/tax-provider/) and [`sms-provider`](thirdparty/sms-provider/) are mocks too, and can play a bad vendor.
- `services/keycloak` — Keycloak with Duebird's own sign-in steps: emailed links, social sign-in with verified emails only, and MFA after any of them.
- `compose.yaml` — the API with a real PostgreSQL, Redis, Keycloak and Mailpit, for local use and `make e2e`.
- `Makefile` — `make install|test|image SERVICE=api` (or `SERVICE=worker`, `SERVICE=renderer` and `SERVICE=web`, whose tests need Docker), `make image SERVICE=keycloak`, `make e2e`. CI runs these, so you run what CI runs.

## Paved roads

Every feature uses these. `make test` fails if code goes around them.

| Need | Use | Rule |
|---|---|---|
| Read or write data | `database.withOrganization(req.membership, …)` in `src/db/` | Repositories exist only inside an organization. Row-level security is the second layer |
| Change the schema | A new numbered file in `src/db/migrations/` | A tenant table needs row-level security and a policy |
| Call another service | `createSafeClient` in `src/http/` | Listed origins only, no redirects. `internal: true` is for Duebird's own services only |
| Call an address a customer gave | `createPublicClient` in `src/http/`, `public_client` in the worker | Public HTTPS addresses only, checked on every call |
| Send a text message | `src/sms.py` in the worker, from a row | It costs money: count it in the transaction that records it. The row's ID is the idempotency key |
| Tell customers' systems about a change | Nothing: triggers in migration 008 record it with the change itself. For a new event, add a trigger | IDs, numbers and amounts only. Never names, addresses or typed text |
| Send email | `createMailer` in `src/mail/` | Plain text. Tokens go after the `#` in links |
| Do work in the background | Record it in a table, commit, then `jobs.publish` in `src/jobs/`, with the row's ID only | The worker acts on the row, never on the job. It must be safe to run twice |
| Record a payment | Only `src/payments/events.js`, through `src/db/payment-events.js` | No other code, and no other database role, can mark an invoice paid |
| Give money back | `request_refund` and `issue_credit_note` in the database, through `refunds` and `creditNotes` in `src/db/repositories.js` | They check the amount under a row lock. No service can write those tables, `amount_credited` or `credit_balance` itself |
| Make a request safe to repeat | `requireIdempotencyKey` on the route, then `once` in `src/idempotency.js` around the work, inside its transaction | The first answer is final. The same key for another request is a 409 |
| Limit something per day | Count the rows in the transaction that adds one, after `lockOrganization` in `src/db/repositories.js` | Take that lock after those on customers and invoices |
| Store or serve a file | `src/files/`: `files.put`, then `files.link` after loading the row in its organization | A key is made of IDs only. Files are downloads, never pages |
| Accept an image | `readImage` in `src/files/images.js` | The bytes decide, and only the picture is kept |
| Accept a document | `readReceipt` and `cleanName` in `src/files/receipts.js` | JPEG, PNG or PDF, by content. The name is for display and never part of a key |
| Put text in a PDF | `src/documents/` in the worker | Every value is escaped. `safe` and `Markup` are banned |
| Raise an alert | `log(event, { alert: true, … })` | IDs and outcomes only |
| Know who is calling | `authenticate` in `src/auth/`, then `req.caller` | Never take the organization from the request |
| Decide who may do it | `authorize("<operationId>")`, then `req.membership` | The rules are in `src/auth/policy.js` and must match `authorization-matrix.csv`. People need a role, API tokens a scope |
| Serve something outside an organization | `authenticatePerson` | API tokens are refused there: no policy says what they may do |
| Select rows for a file | `src/db/table_queries.py` in the worker | Names are looked up in a fixed list and quoted, values are bound. It runs as `duebird_reader`, which can't write |
| Write a CSV | `to_csv` in `src/csv_files.py` in the worker | No cell can start a formula |
| Let staff see something | A route under `/internal/admin`, in `src/staff/` | `requireStaff` runs for all of them. Record it in the same transaction, or show nothing. Staff change no customer's data |
| Let staff see it as a member | `view: true` in `src/auth/policy.js` | Only for operations that change nothing. Without it, impersonation gets a 404 |
| Know a browser again | `createSessions` in `src/auth/` | A random ID in a `__Host-` cookie, everything else in Redis. Changes need the web app's own `Origin` |
| Serve a page or a new path to the outside | `services/web` | What the Caddyfile doesn't list is a 404 |
| Limit a route | `limit("<class>")` in `src/ratelimit/`, first on the route | Must be the route's `x-rate-limit-class`. `standard` counts the person. `sensitive`, `expensive` and `costly` count the organization: `limitOrganization`, after `authorize` |
| Validate a body | `validateBody` in `src/contract.js` | The schema must match `api/openapi.yaml` |
| Validate a query | `validateQuery` in `src/contract.js`, then `req.filters` | Same. Parameters the contract doesn't name are refused |
| Add up money | `calculateTotals` in `src/invoices/totals.js` | Whole minor units, never a float |

## Try it

**New here? Follow [Run Duebird on your own machine](RUN-LOCALLY.md),** which starts from nothing. In short:

```bash
bash make-env.sh         # writes .env with random values
docker compose down      # always before `up`: see the guide
docker compose up -d --build --wait
curl -i localhost:8080/v1/signup -H 'content-type: application/json' \
  -d '{"organizationName":"Nile Design","email":"owner@nile.test"}'
# The token is in the email, after #token=
curl -i localhost:8080/v1/signup/verify -H 'content-type: application/json' -d '{"token":"<token>"}'
```

The mock payment provider's page is on port 8082. `npm run test:smoke` in `services/api` goes through the whole product once.

Mail arrives in Mailpit at <http://localhost:8025>. Nothing is created until the token is used. Then Keycloak emails a second link, for choosing a password.

People sign in at Keycloak through the authorization code flow, never through the API. Open <http://localhost:5173> and choose "Sign in": the API starts the flow, and the browser gets a session cookie at the end. `make e2e` plays the browser. The same tests run against a cluster: see `services/api/test/support/environment.js`.

## Branches

- **`training`** holds every feature and every injected scenario — the deliberately vulnerable edition.
- **`main`** takes merges from `training`, and security **fixes land only here**, so `main` becomes the secure edition.

## The pipeline

In the local Gitea forge ([`.gitea/workflows/`](../.gitea/workflows/)):

- A pull request builds and tests on the **build** runner (no deploy keys).
- A push to `main` builds, pushes the image, and deploys to **staging** by digest on the **deploy** runner.
- Production is a manual, main-only release of a digest already live in staging.

The public GitHub mirror runs only one hardened workflow ([`.github/workflows/ci.yaml`](../.github/workflows/ci.yaml)) — secret scan and tests, read-only, no deploy.

## Validated in the build sandbox (2026-12-26)

- `npm test` passes; the service serves `/healthz` and `/`, leaks no `x-powered-by`.
- The image **builds**, runs **non-root** (uid 1000) with a **read-only** root filesystem, matching the Helm chart's `securityContext`.

Not run here (for your machine): the pipeline itself — it needs the Gitea forge, the runners and the kind cluster. That's the commit→staging run you do to close out the foundation.
