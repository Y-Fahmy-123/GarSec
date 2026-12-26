# deploy

The Helm chart that puts Duebird into a namespace. Built to [platform design 1.0](../docs/03-platform/platform-design.md).

For v1.0 this is a thin chart — one web service — because the product itself is built in later phases. What matters now is the **security shape** the rest of the product grows into.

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

## What the namespace must already have

The API won't start without these, and `helm --wait` fails the deploy if one is missing:

- The `duebird-app` secret, from [`infra/secrets/make-secrets.sh`](../infra/secrets/make-secrets.sh).
- PostgreSQL at `postgres:5432` with a `duebird` database and the roles from [`infra/db/roles.sql`](../infra/db/roles.sql). An init container applies the migrations.
- Keycloak at `keycloak:8080` with the realm from [`infra/keycloak/duebird-realm.json`](../infra/keycloak/duebird-realm.json).

  Keycloak also needs `KEYCLOAK_ADMIN_CLIENT_SECRET`, `SMTP_HOST`, `SMTP_PORT` and `SMTP_FROM` in its environment when it imports the realm.
- Redis at `redis-sessions:6379` with a `duebird_api` user, limited as in [`app/compose.yaml`](../app/compose.yaml). Without it, limited routes answer 503.

Once a proxy sits in front of the API, set `trustedProxies` to its address. Until then every client behind it shares one rate limit.

This chart doesn't deploy PostgreSQL, Redis or Keycloak. Host names and ports are in `values.yaml`.

## Verified (2026-12-26)

- `helm lint` passes.
- Renders by digest into the right namespace.
- Refuses a missing digest, a tag passed as a digest, and an unknown environment.
