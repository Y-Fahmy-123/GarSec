# Secrets

Duebird's secrets — the database and Redis passwords, Keycloak's, the vendor keys, and the **signing key** that mints tenant tokens (T-IDN-18) — are Kubernetes Secrets, created at setup **from your environment**, never from a file in this repo and never in an image.

`make-secrets.sh` reads them from the environment (or generates the signing key if you don't supply one) and creates them in a namespace. Nothing is written to disk here.

```bash
# staging
SIGNING_KEY="$(openssl rand -base64 48)" \
DB_PASSWORD=... DB_MIGRATOR_PASSWORD=... REDIS_PASSWORD=... \
KEYCLOAK_ADMIN_PASSWORD=... KEYCLOAK_CLIENT_SECRET=... KEYCLOAK_ADMIN_CLIENT_SECRET=... \
  ./make-secrets.sh duebird-staging
```

| Key in `duebird-app` | Who uses it |
|---|---|
| `db-password` | The API, as `duebird_api` (row-level security applies) |
| `db-migrator-password` | The migration init container only, as `duebird_migrator` |
| `keycloak-client-secret` | The API, to sign people in (client `duebird-login`) |
| `keycloak-admin-client-secret` | The API, to create users in the `duebird` realm (client `duebird-provisioner`) |
| `keycloak-admin-password` | Keycloak's own administrator. The API never receives it |

The database roles come from [`../db/roles.sql`](../db/roles.sql) and the realm from [`../keycloak/duebird-realm.json`](../keycloak/duebird-realm.json), which reads both client secrets from Keycloak's environment.

## What this is, and isn't (T-IDN-18)

For v1.0 on one machine, a Kubernetes Secret is the store. That's honest about its limits:

- **Secrets in a kind cluster's etcd are not encrypted at rest** by default — they're base64, not encrypted. Anyone who can read etcd on the machine can read them.
- There's no rotation, no audit of access, no central manager.

That's acceptable for a single-machine v1.0 because the whole machine is the trust boundary (same reasoning as RA-001). A real secret manager (Vault, a cloud KMS, or sealed-secrets with an external key) comes **before any multi-host or production-beyond-pilot deployment** — the same line every other single-machine acceptance draws. If you want this tracked as a formal risk acceptance rather than a design note, say so and it becomes RA-012.

The deployer service account can **create and update** secrets but not read them back (see `../rbac/`), so CI can write a secret without being able to exfiltrate existing ones.
