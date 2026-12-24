# Duebird — Platform design

| | |
|---|---|
| Version | 0.9, **draft** |
| Author | Tarek Mansour, platform engineer |
| Status | Waiting for AppSec's threat model (P3 step 2) |
| Last updated | 2026-12-24 |

How a change gets from a developer's laptop to production, and what it runs on. The product itself is described in the [architecture](../02-design/architecture.md).

> **Learning with this?** This is a first draft by a busy engineer, and nobody from security has read it. Your job in the next step is to find out what's wrong with it.

## Overview

```mermaid
flowchart LR
  dev([Developer])
  pub([Public npm and PyPI<br/>simulators])
  subgraph platform [Platform, Docker Compose]
    git[Gitea<br/>code, reviews, packages, images]
    run[Runner<br/>runs every job]
    npm[npm proxy]
    pip[PyPI proxy]
    bot[Code-quality bot]
  end
  subgraph cluster [Kubernetes, kind]
    stg[Namespace<br/>duebird-staging]
    prod[Namespace<br/>duebird-prod]
  end
  dev -- "push, pull request, review" --> git
  git -- "jobs, secrets" --> run
  run -- "status, logs, images" --> git
  run --> npm --> pub
  run --> pip --> pub
  run -- "helm upgrade" --> stg
  run -- "helm upgrade" --> prod
  stg -- "pull images" --> git
  prod -- "pull images" --> git
  bot -- "comments on pull requests" --> git
```

## Components

| Component | What it does | Version |
|---|---|---|
| **Gitea** | Code, reviews, secrets for CI, and the registry for our own npm, Python and container packages | 28.5.0 |
| **Gitea Runner** | Runs workflow jobs in containers | 6.2.1 |
| **Verdaccio, pypiserver** | Stand in for the public registries, so nobody publishes test packages to the real ones | 7.2.0, 2.4.3 |
| **kind** | A one-node Kubernetes cluster holding staging and production | Kubernetes 1.34 |
| **Mailpit** | Catches all outgoing email | latest at build time |

The platform runs in Docker Compose, outside the cluster it deploys to. If the cluster breaks, we can still build and deploy a repair.

## Repositories and people

| Repository | Holds | Who can write |
|---|---|---|
| `duebird/app` | API, web app, payer pages, workers | Developers |
| `duebird/infra` | Helm chart, cluster setup, platform configuration | Developers, platform engineer |
| `duebird/pdf-common` | Shared Python library for the PDF jobs, published as `duebird-pdf-common` | Developers |

- People register on Gitea themselves, and an owner adds them to the team. This keeps me out of the way when somebody joins.
- `main` is protected: changes arrive by pull request, with one approval and a passing pipeline.
- For urgent fixes there are `release/*` branches. Whoever is on call can push to them directly.

Two service accounts exist. `ci-bot` creates repositories, publishes packages and writes build statuses. `quality-bot` reads code and comments on pull requests. Both are administrators, because permissions would otherwise have to be set by hand for every new repository.

## The pipeline

| Event | What runs |
|---|---|
| Pull request | Lint, unit tests, image build |
| Merge to `main` | The same, then push images, then deploy to staging |
| Push to `release/*` | The same, then push images, then deploy to production |

- **Every job calls a `make` target,** so developers run exactly what CI runs.
- **One runner** takes all jobs. It keeps running between jobs and keeps its caches, which cuts a build from minutes to seconds. It builds images through the machine's own Docker socket.
- **Images** are tagged with the commit, and also with `staging` or `release`. The Helm chart deploys the `staging` and `release` tags, so a rollback is just moving a tag.
- **Dependencies:** npm installs go through Verdaccio. Python installs use our registry, with the public one as an extra index for everything we don't publish ourselves.

## Credentials

| Credential | Used for | Stored in |
|---|---|---|
| Registry token (`ci-bot`) | Publishing images and packages; installing private packages during image builds | CI secret, available to all jobs in the organization |
| Staging and production kubeconfig | Deploying | CI secret, available to all jobs in the organization |
| `quality-bot` token | Commenting on pull requests | The bot's environment file |
| Runner registration token | Adding a runner | Compose environment file |
| Product secrets (database, Redis, Keycloak, vendors, signing key) | Running Duebird | Kubernetes secrets, created from the infra repository's values file |

## The cluster

One cluster with two namespaces. Each namespace holds a full copy of Duebird, including its own database, Redis, Keycloak and file store. See [ADR-010](../adr/ADR-010-kubernetes.md).

Network policies follow the arrows in the architecture's container diagram. Everything else is denied.

## Logs

Job logs stay in Gitea, where developers already look. Central logging comes with the rest of the monitoring in P7.

## Will it fit on 16 GB?

Docker Desktop on Windows may use half of the machine's memory by default, so the real budget is **8 GB**.

| What | Memory when idle | How we know |
|---|---|---|
| Gitea, Verdaccio, pypiserver | 285 MB | Measured |
| Kubernetes itself | 580 MB | Measured |
| Keycloak | 600 MB | Measured, in development mode |
| PostgreSQL, two Redis, file store | 100 MB | Measured, empty |
| Renderer | 200 MB | Peak from [spike 3](../02-design/spike-results/spike-3.md) |
| API, workers, scheduler, Flower, OPA, Caddy | 700 MB | **Estimate** |
| A build job | 2 GB | **Estimate** |

With **one** copy of Duebird, that's about 4.5 GB during a build. With staging and production together it's about 6 GB, before any real load. It fits, with little to spare, so staging is scaled down to nothing when nobody is testing.

## Left out on purpose

These can wait until after launch:

- A fresh runner for every job. It loses the cache, and builds get slower.
- Signing images. The registry is private, and it's one more key to look after.
