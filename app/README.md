# app — the Duebird product

The invoicing SaaS, built across the P4 sprints. This is the **foundation**: a
minimal API that exists to prove the pipeline (commit → build → deploy to
staging by digest). Real features arrive sprint by sprint.

- [`CLAUDE.md`](CLAUDE.md) — how the team codes. The paved-road rules every feature follows.
- `services/api` — the API service (Node 22, Express). Right now: `/healthz` and `/` (reports the running build).
- `Makefile` — `make install|test|image SERVICE=api`. CI runs these, so you run what CI runs.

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
