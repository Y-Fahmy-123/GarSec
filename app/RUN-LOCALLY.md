# Run Duebird on your own machine

From nothing to a paid invoice. Everything runs in Docker and listens on this machine only. No real mail, text message or money leaves it: those vendors are stand-ins.

## What you need

- **Docker** with Compose, running. On Windows or macOS, that's Docker Desktop. The stack uses about 1.5 GB of memory. Building it takes more, so give Docker 4 GB or more, and about 10 GB of free disk.
- **Git.** On Windows, type every command below in **Git Bash**, which comes with it, not in PowerShell.
- **Node 22**, only for the automatic check in step 3.
- **Chrome or Edge.** This page was tested in Chrome. Safari refuses the sign-in cookie on a plain `http://localhost`, and other browsers are untested.

## 1. Settings

```bash
git clone https://github.com/Y-Fahmy-123/GarSec.git
cd GarSec/app
bash make-env.sh
```

`make-env.sh` writes `app/.env` with a random value for every password and key. Git ignores that file.

**Is one of the ports taken?** The stack uses 8080 to 8083 and 8025, which you can change at the end of `.env`, and 5173 and 5174, which you can't. If you change `API_PORT`, use the new port wherever this page says 8080.

## 2. Start

```bash
docker compose down
docker compose up -d --build --wait
```

The first time downloads and builds everything, which can take several minutes. After that it takes about a minute. It's ready when the command ends without an error. `migrate` and `files-setup` then show as `Exited (0)`: they do one job and stop.

| Open | What |
|---|---|
| <http://localhost:5173> | Duebird's web app |
| <http://localhost:8025> | Mailpit: every email that Duebird sends |
| <http://localhost:8080/healthz> | The API |
| <http://localhost:8081> | Keycloak, which signs people in. Its administrator is `admin`, with `KEYCLOAK_ADMIN_PASSWORD` from `.env` |

> **Always `down` before `up`.** The data lives only as long as the containers, and not all of them are replaced together. After a second `up --build`, or after a restart of Docker or the machine, Keycloak and the database no longer know the same people, and signing in fails. `down` first gives you a clean, empty stack.

## 3. Check it

```bash
cd services/api
npm ci
npm run test:smoke
cd ../..
```

This is one new customer's first hour, from the outside: sign up, sign in, add a customer, send an invoice, pay it, make the PDF, refund, credit, attach a file, register a webhook, and run a report and an export. It ends with `# pass 9` and `# fail 0`. It needs the internet for one step, the webhook. Without it, put `E2E_OFFLINE=1` in front of the last command.

## 4. Use it yourself

**The web app only shows things so far:** who you are, your organizations and their invoices. Signing up and creating things go through the API, so this part has some commands to copy.

**Sign up.** Any address works, because all mail lands in Mailpit.

```bash
curl -i localhost:8080/v1/signup -H 'content-type: application/json' \
  -d '{"organizationName":"Nile Design","email":"owner@nile.test"}'
```

Open the email in [Mailpit](http://localhost:8025). **Don't click its link:** the web app has no page for it yet, so you'd get a 404. Copy the part after `#token=` into this:

```bash
curl -i localhost:8080/v1/signup/verify -H 'content-type: application/json' -d '{"token":"<token>"}'
```

A second email arrives. Click the link in that one, and choose a password of at least 12 characters.

**Sign in.** Open <http://localhost:5173>, choose "Sign in", and use that address and password. You see your organization, with no invoices yet.

**Send an invoice.** Stay on that page, open the browser's developer tools (F12), and paste this into the Console. Chrome may ask you to type `allow pasting` first.

```js
const { api } = await (await fetch("/config.json")).json();
const call = async (method, path, body) => {
  const res = await fetch(api + path, { method, credentials: "include", body: body && JSON.stringify(body),
    headers: { "idempotency-key": crypto.randomUUID(), ...(body && { "content-type": "application/json" }) } });
  const text = await res.text();
  return text ? JSON.parse(text) : res.status;
};
const org = (await call("GET", "/v1/me")).memberships[0].orgId;
const customer = await call("POST", `/v1/orgs/${org}/customers`, { name: "Delta Shop", email: "payer@delta.test" });
const dueDate = new Date(Date.now() + 30 * 86400000).toISOString().slice(0, 10);
const invoice = await call("POST", `/v1/orgs/${org}/invoices`, {
  customerId: customer.id, dueDate, lineItems: [{ description: "Logo", quantity: 1, unitAmount: 5000 }] });
await call("POST", `/v1/orgs/${org}/invoices/${invoice.id}/send`);
```

`unitAmount` is in cents. The invoice comes to 57.00, because the stand-in for the tax provider adds 14%.

**Pay it.** The invoice's email is in Mailpit. Click its link, then pay on the stand-in provider's page. No card is needed. Reload the web app: the invoice is `paid`.

Everything else the API can do is in [`api/openapi.yaml`](../api/openapi.yaml). Refunds and API keys also want a one-time code from the last 10 minutes. Set one up at <http://localhost:8081/realms/duebird/account> under "Signing in", then sign out of the web app and in again.

## 5. Stop

```bash
docker compose --profile test down
```

This also deletes the data. Start again from step 2: `.env` stays.

## When something's wrong

| You see | Do |
|---|---|
| `set ..._PASSWORD in .env`, or another missing value | Your `.env` is older than the code. Move it away and run `bash make-env.sh` again |
| `port is already allocated`, or `ports are not available` | Another program uses that port. Change it at the end of `.env`, then step 2 |
| Signing in says the password is wrong, but it isn't | The containers were replaced one by one. Do step 2 again, and sign up again |
| A 429 answer | You hit a rate limit. Wait a minute, or do step 2 again |
| Anything else | `docker compose ps -a` shows which service isn't healthy, and `docker compose logs <service>` why |

The whole end-to-end suite is `make e2e`. Without `make`, from `app/`:

```bash
docker compose --profile test down
docker compose --profile test up -d --build --wait
cd services/api && npm ci && npm run test:e2e
```
