# P2 step 3 — Spikes

> **Status: all four are done.** See the [results](spike-results/). To run one yourself, follow the [spike guide](../../learn/p2/task-3-spikes.md) and don't open the results first.

A spike is a small, throwaway experiment that answers one question we can't settle by reading. Four ADRs depend on something nobody has tried yet, so they stay **Proposed** until their spike gives an answer.

| Spike | Question | Decides | Run order |
|---|---|---|---|
| [1](#spike-1--tenant-isolation-in-the-worker) | Can the worker obey row-level security and still finish the nightly jobs in time? | ADR-002 | 2nd |
| [2](#spike-2--sending-jobs-from-express-to-python) | Can Express send jobs to a Python Celery worker without the abandoned library? | ADR-004 | **1st** |
| [3](#spike-3--isolated-pdf-renderer) | Can Chromium make our PDFs with its sandbox on and no network? | ADR-006 | 3rd |
| [4](#spike-4--single-sign-on-that-stays-in-its-tenant) | Can Keycloak enforce our sign-in rules without custom code? | ADR-005 | 4th |

Spike 2 goes first because its fallback removes a component, which would change the data flow diagrams. The other three don't change the shape of the system, so the diagrams can start once spike 2 is done.

## Rules

1. **The code is thrown away.** It lives on a branch named `spike/<number>-<name>` that is never merged. It has no reviews, no polish, and must not be copied into the product.
2. **Only the result is merged:** one page in `docs/02-design/spike-results/`, using the template below, plus the change to the ADR.
3. **Every security test needs a control.** First show the attack working against the unsafe version, then show it failing against ours. A test that has never failed proves nothing.
4. **"No" is a good result.** It costs an afternoon now instead of a rewrite in P4.
5. **No real secrets or personal data.** Use invented values only.

## How to run one

1. `git switch main && git pull && git switch -c spike/2-queue`
2. Open Claude Code in the repository and paste the spike's prompt.
3. Read the test code before trusting its output. Check that the control really attacks what it claims to.
4. Run the "Check yourself" steps by hand.
5. Push the spike branch so the evidence is kept, and don't open a pull request for it.
6. From `main`, create `docs/spike-2-result`, write the result page, update the ADR's status, and open a pull request.

The numeric limits below are starting targets chosen for one 16 GB machine. If a result misses one narrowly, discuss the limit instead of quietly changing it.

---

## Spike 1 — Tenant isolation in the worker

**Why we're unsure.** The first design let the worker skip row-level security because per-tenant loops might be slow. Nobody measured it.

**Passes when**

| # | Criterion |
|---|---|
| 1 | With 1,000 organizations and 200,000 invoices, a nightly job that runs one transaction per organization finishes in under 5 minutes |
| 2 | A worker query with no tenant filter returns only the current organization's rows |
| 3 | With a pool of one connection, a second request never sees the first request's organization |
| 4 | A query with no organization set fails with an error |
| 5 | A pay token hash resolves to its organization through the lookup function, and the application role can't read the token table directly without an organization |

**Control:** the same tests with a `BYPASSRLS` role (2 must leak) and with plain `SET` instead of `SET LOCAL` (3 must leak).

**If it fails:** keep row-level security and process organizations in batches, one worker per batch. Going back to `BYPASSRLS` isn't an option.

**Prompt**

```text
Read docs/adr/ADR-002-multi-tenancy.md and "Spike 1" in docs/02-design/spikes.md.
Build a throwaway experiment in spikes/1-rls/ with Docker Compose, PostgreSQL 16,
one Node script using pg (the API side) and one Python script using psycopg (the worker side).
- Create only the tables needed: organizations, invoices, pay_tokens.
- Create the roles duebird_api and duebird_worker. Neither owns the tables or has BYPASSRLS.
- Seed 1,000 organizations and 200,000 invoices, unevenly spread.
- Write one test per pass criterion. For each control, run the unsafe version first
  and show that it leaks.
- Compare the per-organization loop with a single cross-tenant query, and print both times.
- The lookup function must be SECURITY DEFINER with a fixed search_path, and EXECUTE
  must be revoked from PUBLIC.
Don't build anything else. Finish with a table: criterion, result, evidence.
If a criterion fails, report it. Don't change the criterion.
```

**Check yourself:** connect with `psql` as `duebird_worker`, set an organization inside a transaction, and run `SELECT DISTINCT org_id FROM invoices`. You should see one value.

---

## Spike 2 — Sending jobs from Express to Python

**Why we're unsure.** Celery is a Python system. The Node library for it has had no release since April 2022, so we plan to write the job message ourselves. Celery documents the format, but we haven't proved that we can produce it.

**Passes when**

| # | Criterion |
|---|---|
| 1 | A job published from Node by our own code runs in a current Celery worker, with its result, retries and delay working |
| 2 | The publisher is under about 150 lines and depends only on a maintained Redis client |
| 3 | The worker refuses a message in pickle format |
| 4 | A job with arguments that don't match its schema is rejected and stays visible as failed |
| 5 | Redis refuses a client with no password, and the API's account can't read job results it doesn't need or run admin commands such as `CONFIG` and `FLUSHALL` |
| 6 | Killing the worker mid-job and restarting it runs the job again, and a refund with the same ID is sent to the mock provider only once |

**Control:** a worker that accepts pickle runs the pickle message; Redis with no password accepts everyone; a refund job without the idempotency key pays twice.

**If it fails:** use a queue table in PostgreSQL (`FOR UPDATE SKIP LOCKED`) and drop Celery, Flower and the second Redis. That changes the architecture, so ADR-004 is rewritten and reviewed again.

**Prompt**

```text
Read docs/adr/ADR-004-job-queue.md and "Spike 2" in docs/02-design/spikes.md.
Build a throwaway experiment in spikes/2-queue/ with Docker Compose: Redis 7, a Python
Celery worker, a Node 22 script, and a tiny mock payment provider that counts refunds.
- Write the Node publisher by hand from Celery's documented message protocol (version 2).
  Don't use celery-node or any other Celery library for Node.
- Give each service its own Redis ACL user with the fewest keys and commands that work.
  List the exact ACL rules you ended up with, and why each command is needed.
- Pin accept_content and result_accept_content to JSON.
- Set the worker up so a job is redelivered if the worker dies while running it.
- Write one test per pass criterion. Run each control first and show it failing.
Don't build anything else. Finish with a table: criterion, result, evidence.
If a criterion fails, report it. Don't change the criterion.
```

**Check yourself:** run `redis-cli` inside the container with no login and try `KEYS *`. Then read the publisher line by line: we'll own this code, so you should be able to explain every field in the message.

---

## Spike 3 — Isolated PDF renderer

**Why we're unsure.** Chromium's sandbox often doesn't start inside a container with default settings, and the usual advice is to turn it off. We want it on, with no network and no secrets.

**Passes when**

| # | Criterion |
|---|---|
| 1 | Chromium runs with its sandbox **on**, as a non-root user, without `--privileged` or `SYS_ADMIN` |
| 2 | Hostile HTML can't reach the internet, the cloud metadata address, or any other container, and can't read local files |
| 3 | An invoice with a logo and Arabic and English text looks right, with fonts and images embedded in the HTML |
| 4 | Peak memory stays under 500 MB, and a normal invoice renders in under 3 seconds |
| 5 | HTML that never finishes loading is stopped after 15 seconds, and the next invoice still renders |

**Control:** the same hostile HTML in a container with normal networking and no request blocking must reach a test server.

**If it fails:** if only the sandbox fails, record the reason and decide on compensating controls with AppSec. If memory or quality fails, try a PDF library without a browser, such as WeasyPrint.

**Prompt**

```text
Read docs/adr/ADR-006-pdf-rendering.md and "Spike 3" in docs/02-design/spikes.md.
Build a throwaway experiment in spikes/3-renderer/ with Docker Compose: a renderer container
(Playwright with Chromium), a caller container that sends HTML and receives PDF bytes,
and a "canary" HTTP server that logs every request it gets.
- The renderer sits on an internal network that only the caller shares. It is non-root,
  has a read-only filesystem with a tmpfs for temporary files, and all capabilities dropped.
- Turn chromium_sandbox on explicitly. If it needs a seccomp profile, add the smallest one
  that works and explain what it allows beyond Docker's default. Don't use --no-sandbox,
  --privileged, SYS_ADMIN or seccomp=unconfined.
- Prove the sandbox is active from inside the running browser, not from the configuration.
- Write hostile HTML that tries: an image, a stylesheet, fetch, an iframe, a redirect,
  a file:// URL, and http://169.254.169.254/. Run it against the control first and show
  the canary receiving requests, then against the real setup.
- Render one realistic invoice with Arabic and English text and save the PDF.
Don't build anything else. Finish with a table: criterion, result, evidence.
If a criterion fails, report it. Don't change the criterion.
```

**Check yourself:** open the PDF and read the Arabic text for broken letters or wrong direction. Search the spike's files for `no-sandbox` and `unconfined`.

---

## Spike 4 — Single sign-on that stays in its tenant

**Why we're unsure.** ADR-005 makes five promises about Keycloak. We know what we want, but not whether configuration alone can do it.

**Passes when**

| # | Criterion |
|---|---|
| 1 | A tenant's provider that claims the email of an existing Duebird user **isn't** linked to that user automatically |
| 2 | Linking works only when the tenant has verified the email's domain and the user signs in to the existing account |
| 3 | The API can tell from the token which provider opened the session, and refuses another organization until the user passes MFA |
| 4 | A user with no MFA can't set it up from a session opened by a tenant's provider |
| 5 | Staff sign in through a separate realm, always with MFA, and a customer token is refused on a staff route |

**Control:** Keycloak set to link automatically by email must hand over the victim's account.

**If it fails:** for a rule Keycloak can't enforce, enforce it in the API when the session is created. If criterion 1 can't be met either way, enterprise SSO leaves v1.0.

**Prompt**

```text
Read docs/adr/ADR-005-identity-and-sessions.md, stories SSO-1 and AUTH-2 in
docs/01-requirements/user-stories.md, and "Spike 4" in docs/02-design/spikes.md.
Build a throwaway experiment in spikes/4-sso/ with Docker Compose: Keycloak 26 as Duebird's
identity service, a second Keycloak acting as a tenant's own provider that the attacker
administers, and a minimal Express app that shows the session and enforces the organization rule.
- Create the duebird and duebird-staff realms from exported JSON files, so the setup repeats.
- Victim: accountant@firm.test, a member of organizations A and B. The attacker runs
  organization A's provider and creates a user there with the same email address.
- Run the control first: automatic linking on, showing the attacker inside the victim's
  account and in organization B. Then show each pass criterion with the real setup.
- Try Keycloak's Organizations feature for tying a provider to a tenant and its domains.
  Say plainly what it gives us and what the API still has to do.
- List every rule as "enforced by Keycloak configuration" or "enforced by the API".
Don't build anything else. Finish with a table: criterion, result, evidence.
If a criterion fails, report it. Don't change the criterion.
```

**Check yourself:** play the attacker in a private browser window. Sign in through organization A's provider as the accountant and try to open organization B.

---

## Result template

Save as `docs/02-design/spike-results/spike-<number>.md`.

```markdown
# Spike <number> result — <name>

| | |
|---|---|
| Date | |
| Run by | |
| Branch | `spike/<number>-<name>` at commit `<hash>` |
| Answer | Yes / Yes, with changes / No |

## Results

| # | Criterion | Result | Evidence |
|---|---|---|---|

## Controls

What the unsafe version did, and how we know the test can fail.

## What surprised us

## What changes in the ADR

## What P4 must remember
```
