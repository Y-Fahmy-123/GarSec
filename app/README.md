# app — the Duebird product

The invoicing SaaS, built across the P4 sprints. This is the **foundation**: a
minimal API that exists to prove the pipeline (commit → build → deploy to
staging by digest). Real features arrive sprint by sprint.

- [`CLAUDE.md`](CLAUDE.md) — how the team codes. The paved-road rules every feature follows.
- `services/api` — the API service (Node 22, Express). `/healthz` and `/` (the running build), plus the first slice: `POST /v1/organizations` and `GET /v1/me`.
- `compose.yaml` — the API with a real PostgreSQL, Redis, Keycloak and Mailpit, for local use and `make e2e`.
- `Makefile` — `make install|test|image SERVICE=api`. CI runs these, so you run what CI runs.

## Paved roads

Every feature uses these. `make test` fails if code goes around them.

| Need | Use | Rule |
|---|---|---|
| Read or write data | `database.withOrganization(req.caller, …)` in `src/db/` | Repositories exist only inside an organization. Row-level security is the second layer |
| Change the schema | A new numbered file in `src/db/migrations/` | A tenant table needs row-level security and a policy |
| Call another service | `createSafeClient` in `src/http/` | Listed origins only, no redirects. `internal: true` is for Duebird's own services only |
| Know who is calling | `authenticate` in `src/auth/`, then `req.caller` | Never take the organization from the request |
| Limit a route | `limit("<class>")` in `src/ratelimit/`, first on the route | Must be the route's `x-rate-limit-class`. Only `public-auth` and `standard` exist so far |
| Validate a body | `validateBody` in `src/contract.js` | The schema must match `api/openapi.yaml` |

## Try it

```bash
cp .env.example .env     # fill in random values
docker compose up -d --build --wait api
curl -i localhost:8080/v1/organizations -H 'content-type: application/json' \
  -d '{"organizationName":"Nile Design","email":"owner@nile.test","displayName":"Nile Owner","password":"<12+ characters>"}'
```

The verification email arrives in Mailpit at <http://localhost:8025>. The account can't sign in until its link is used.

People sign in at Keycloak through the authorization code flow, never through the API. The web app that does this comes later, and will need its own client in the realm with an audience mapper for `duebird-api`. Until then, `make e2e` goes through the whole flow with a client it creates and removes.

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
