# Secrets

Duebird's secrets — the database and Redis passwords, Keycloak's, the vendor keys, and the **signing key** that mints tenant tokens (T-IDN-18) — are Kubernetes Secrets, created at setup **from your environment**, never from a file in this repo and never in an image.

`make-secrets.sh` reads them from the environment (or generates the signing key if you don't supply one) and creates them in a namespace. Nothing is written to disk here.

```bash
# staging
POSTGRES_PASSWORD=... DB_PASSWORD=... DB_MIGRATOR_PASSWORD=... \
KEYCLOAK_DB_PASSWORD=... REDIS_PASSWORD=... \
KEYCLOAK_ADMIN_PASSWORD=... KEYCLOAK_ADMIN_CLIENT_SECRET=... \
KEYCLOAK_WEB_CLIENT_SECRET=... KEYCLOAK_STAFF_CLIENT_SECRET=... \
DB_WORKER_PASSWORD=... DB_RECON_PASSWORD=... DB_PAYMENTS_PASSWORD=... \
JOBS_API_PASSWORD=... JOBS_GENERAL_PASSWORD=... JOBS_MONEY_PASSWORD=... JOBS_BEAT_PASSWORD=... \
PAYMENT_CHECKOUT_KEY=... PAYMENT_PROVIDER_KEY=... PAYMENT_WEBHOOK_SECRET=... \
TAX_PROVIDER_KEY=... SMS_PROVIDER_KEY=... WEBHOOK_SIGNING_KEY="$(openssl rand -hex 32)" \
FILES_ADMIN_PASSWORD=... FILES_API_PASSWORD=... FILES_WORKER_PASSWORD=... \
FILES_MASTER_KEY="$(openssl rand -base64 32)" \
  ./make-secrets.sh duebird-staging
```

| Key in `duebird-app` | Who uses it |
|---|---|
| `postgres-password` | PostgreSQL's own administrator, at first start. No other service receives it |
| `db-password` | The API, as `duebird_api` (row-level security applies) |
| `db-migrator-password` | The migration job only, as `duebird_migrator` |
| `redis-password` | The API, as `duebird_api` on `redis-sessions` (rate limits), and Redis itself |
| `db-worker-password` | `worker-general`, as `duebird_worker` |
| `db-recon-password` | `worker-money`, as `duebird_recon` |
| `db-payments-password` | The API's payment event handler, as `duebird_payments` |
| `jobs-api-password`, `jobs-general-password`, `jobs-money-password`, `jobs-beat-password` | The API, the two workers and the scheduler: one each, as their own user on `redis-jobs` |
| `payment-provider-key` | **`worker-money` only** (SC-X.18), and the mock provider itself. Reads payments and makes refunds |
| `payment-checkout-key` | The API. Opens and expires checkouts, nothing else |
| `payment-webhook-secret`, `payment-webhook-secrets` | The mock provider signs with the first; the API accepts any in the second. To change it without losing events, set `PAYMENT_WEBHOOK_SECRETS="new,old"` for a while |
| `tax-provider-key` | `worker-general`, and the mock tax provider itself |
| `sms-provider-key` | `worker-general`, and the mock SMS provider itself |
| `signing-key` | The API only. Signs the tokens of the public API: an RSA key of at least 2048 bits, PKCS #8 in base64. The script makes one if you don't supply `SIGNING_KEY`. Changing it ends the tokens in use, which last 15 minutes at most; API keys keep working |
| `webhook-signing-key` | The API and `worker-general`. Every webhook endpoint's signing secret is made from it, so a copy of the database isn't enough to forge a delivery. **Keep a copy, and don't change it:** every customer would have to register again |
| `files-api-password`, `files-worker-password` | The API and `worker-general`: one account each on the file store, limited to what they add and read. The API's can also delete receipts |
| `files-admin-password` | The file store, and the job that sets it up on each deploy. No running service receives it |
| `files-master-key` | The file store: encrypts files on disk. **Keep a copy apart from the backups.** Without it the files can't be read, and changing it loses them |
| `keycloak-admin-client-secret` | The API, as `duebird-provisioner`: users in the `duebird` realm, and users and providers in `duebird-sso` |
| `keycloak-web-client-secret`, `keycloak-staff-client-secret` | The API and Keycloak: one for signing members in with a browser, one for staff. Each only turns a code that Keycloak gave out into a sign-in |
| `keycloak-db-password` | Keycloak, for its own database |
| `google-client-id`, `google-client-secret`, `github-client-id`, `github-client-secret` | Keycloak, for social sign-in. Optional |
| `keycloak-admin-password` | Keycloak's own administrator. The API never receives it |

The database roles and the realm are in [`deploy/duebird-data/files/`](../../deploy/duebird-data/files/). Both read these values from the environment, **on first start only**: to change one later, change it in PostgreSQL or Keycloak as well. Redis reads its password at every start.

## What this is, and isn't (T-IDN-18)

For v1.0 on one machine, a Kubernetes Secret is the store. That's honest about its limits:

- **Secrets in a kind cluster's etcd are not encrypted at rest** by default — they're base64, not encrypted. Anyone who can read etcd on the machine can read them.
- There's no rotation, no audit of access, no central manager.

That's acceptable for a single-machine v1.0 because the whole machine is the trust boundary (same reasoning as RA-001). A real secret manager (Vault, a cloud KMS, or sealed-secrets with an external key) comes **before any multi-host or production-beyond-pilot deployment** — the same line every other single-machine acceptance draws. If you want this tracked as a formal risk acceptance rather than a design note, say so and it becomes RA-012.

The deployer service account can **create and update** secrets but not read them back (see `../rbac/`), so CI can write a secret without being able to exfiltrate existing ones.
