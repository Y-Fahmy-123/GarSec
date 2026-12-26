# deploy

The Helm charts that put a copy of Duebird into a namespace. Built to [platform design 1.0](../docs/03-platform/platform-design.md) and the [architecture](../docs/02-design/architecture.md).

| Chart | Holds | Release |
|---|---|---|
| [`duebird-data`](duebird-data/) | PostgreSQL, Redis, Keycloak, Mailpit | `duebird-data`, installed first |
| [`duebird`](duebird/) | Database migrations, then the API | `duebird-api` |

**Why two charts?** Migrations run as a Helm `pre-install` job, and Helm runs those before it creates anything else in the same chart. With PostgreSQL in that chart, the first install would wait for a database that doesn't exist yet. It also means that rolling back the API never touches the database.

## Put it into a namespace

```bash
# Once per namespace: the secrets (see infra/secrets/README.md)
helm upgrade --install duebird-data deploy/duebird-data \
  -f deploy/duebird-data/values-staging.yaml --wait --timeout 10m
helm upgrade --install duebird-api deploy/duebird \
  -f deploy/duebird/values-staging.yaml \
  --set image.repository=git.duebird.local/duebird/api \
  --set image.digest=sha256:<the digest the pipeline built> --wait --timeout 3m
```

The pipeline runs the same two commands as the namespace's `deployer` account, with `HELM_DRIVER=configmap`: that account may not read secrets, which is where Helm keeps its release records by default. Use the same setting when you run them by hand, or Helm won't see the pipeline's releases.

## Deploy by digest, never a tag

The chart **refuses to render without a `sha256:` image digest**. This is the T-CICD-13 fix: a tag like `staging` or `release` can be moved, and whoever moves it changes what production runs; a digest can't be moved. The pipeline (step 5) fills in the digest it built and tested.

```bash
helm template duebird deploy/duebird -f deploy/duebird/values-staging.yaml \
  --set image.repository=git.duebird.local/duebird/app \
  --set image.digest=sha256:<the digest the pipeline built>
```

Passing a tag, or no digest, fails on purpose:

```
image.digest must be a sha256:... digest, not a tag (T-CICD-13)
```

## Also baked in

- Pods run **non-root**, read-only root filesystem, all capabilities dropped, `RuntimeDefault` seccomp.
- `environment` must be `staging` or `prod` — a typo can't invent a namespace.
- Per-environment values in `values-staging.yaml` / `values-prod.yaml`.

## PostgreSQL

| Role | Can | Used by |
|---|---|---|
| `duebird_migrator` | Owns the schema and tables | The migration job only |
| `duebird_api` | Use the tables. Not an owner, not a superuser, no `BYPASSRLS`, so row-level security applies | The API |
| `keycloak` | Its own `keycloak` database and nothing in `duebird` (T-IDN-23) | Keycloak |

The scripts in [`duebird-data/files/`](duebird-data/files/) create them **once, on an empty volume**. Changing a script or a password in the secret doesn't change a database that already exists. The volume survives scaling to zero and `helm uninstall`.

## Keycloak

The realm is [`duebird-data/files/duebird-realm.json`](duebird-data/files/duebird-realm.json), also used by `app/compose.yaml`. It locks an account for a while after 5 failed sign-ins (the login rate limit) and requires passwords of at least 12 characters.

| Client | Kind | For |
|---|---|---|
| `duebird-spa` | Public, authorization code with PKCE | The web app. Redirects only to the environment's `app.` address |
| `duebird-api` | Every sign-in method off, no secret set | The audience of access tokens (`aud=duebird-api`). It can't get tokens itself |
| `duebird-provisioner` | Confidential, service account with `manage-users` only | Creating the user at signup and sending the verification email |

- **The realm is imported once.** After that, change it in Keycloak too: Keycloak skips a realm that already exists.
- **`keycloak.issuer` and `keycloak.publicUrl` must agree** (they're in different charts). If they don't, the API refuses every token.
- **A new account can't sign in until its email is verified.** The link in the email names the `auth.` address.
- **The `auth.` and `app.` addresses aren't served yet.** That needs Caddy, which must also keep the admin console off the public address (SC-ADM-1.3).

Mail lands in the namespace's own Mailpit. To read it: `kubectl port-forward -n duebird-staging svc/mailpit 8025`.

## Redis

`redis-sessions` holds the rate-limit counters (ADR-004). The API's user, `duebird_api`, can touch `rl:*` keys only, and the default user is off. Counters are in memory only, so a restart resets them. While it's down or full, limited routes answer 503.

Once a proxy sits in front of the API, set `trustedProxies` in the `duebird` chart to its address. Until then every client behind it shares one rate limit.

## Memory and idle staging

Limits add up to about 1.8 GB for staging and 2 GB for production, which has two API pods. Staging is stopped when nobody is using it, **by hand**:

```bash
deploy/staging.sh sleep   # stops every pod, keeps the data
deploy/staging.sh wake    # or just deploy: that wakes it too
```

## Verified (2026-12-26)

In a throwaway kind cluster, with both environments running side by side, installed as each namespace's `deployer` account:

| Claim | Result |
|---|---|
| `helm lint` and `helm template` pass for both charts, staging and prod | Confirmed |
| Refuses a missing digest, a tag instead of a digest (API or datastore image), and an unknown environment | Confirmed |
| Migrations finish before the first API pod is created. A failed migration stops the release and the running API is untouched | Confirmed |
| `duebird_api` isn't an owner or superuser, can't bypass row-level security or create tables, and gets an error with no organization set | Confirmed |
| No Duebird role can open Keycloak's database, and Keycloak can't open Duebird's | Confirmed |
| Signup, the verification email in Mailpit, its link, then sign-in as `duebird-spa` with PKCE: the token opens `/v1/me`, which shows only the caller's own organization. Sign-in is refused before the link is used | Confirmed |
| `duebird-spa` is refused with a foreign redirect, without PKCE, and with a password grant. `duebird-api` can't get a token | Confirmed |
| The 11th signup request in a minute gets 429, whatever `X-Forwarded-For` says, and both production API pods share the count | Confirmed |
| With Redis stopped, limited routes answer 503. They recover by themselves when it's back | Confirmed |
| Redis refuses `duebird_api` any other key or command, and refuses the default user | Confirmed |
| `duebird-provisioner` has `manage-users` only: it can create users, but can't read clients or the realm's event settings | Confirmed |
| Staging sleeps, wakes, and is woken by a deploy, with its data kept | Confirmed |
| Memory with no load | Keycloak 430–490 MB, PostgreSQL 55 MB, API 30 MB, Mailpit 8 MB |

The lockout after repeated failures is covered by `make e2e`, in compose.

**Not tested:** the Gitea pipeline itself, and anything through a public address, because there's no Caddy yet.
