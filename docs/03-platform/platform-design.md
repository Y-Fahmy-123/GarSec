# Duebird — Platform design

| | |
|---|---|
| Version | 1.0 |
| Author | Tarek Mansour (platform engineer), with AppSec |
| Status | Agreed at the [P3 risk negotiation](../meetings/2026-12-25-p3-risk-negotiation.md). Built in steps 4–7 |
| Last updated | 2026-12-25 |
| Supersedes | 0.9 draft (commit 7b2a815), which the [pipeline threat model](../../security/threat-model/pipeline/README.md) then tore apart |

How a change gets from a developer's laptop to production, and what it runs on. The product itself is in the [architecture](../02-design/architecture.md).

**What changed from the 0.9 draft.** The draft had all ten of the [OWASP CI/CD Top 10](../../security/threat-model/pipeline/cicd-top-10.md). The threat model found 20 ways to run attacker code in production; the [negotiation](../meetings/2026-12-25-p3-risk-negotiation.md) fixed most before launch and accepted five as dated risks. Each box below says which. A deferral links to its entry in the [risk register](../../security/risk-register.md).

## Overview

```mermaid
flowchart LR
  dev([Developer])
  pub([Public npm and PyPI<br/>simulators])
  subgraph platform [Platform, Docker Compose]
    git[Gitea<br/>code, reviews, packages, images]
    rb[Build runner<br/>no deploy keys]
    rd[Deploy runner<br/>holds kubeconfigs]
    npm[npm proxy]
    pip[PyPI proxy]
    bot[Code-quality bot]
  end
  subgraph cluster [Kubernetes, kind]
    stg[Namespace<br/>duebird-staging]
    prod[Namespace<br/>duebird-prod]
  end
  dev -- "push, pull request, review" --> git
  git -- "build and test jobs" --> rb
  git -- "deploy jobs, from main only" --> rd
  rb -- "status, logs, images by digest" --> git
  rb --> npm --> pub
  rb --> pip --> pub
  rd -- "helm upgrade, by digest" --> stg
  rd -- "helm upgrade, by digest" --> prod
  stg -- "pull images" --> git
  prod -- "pull images" --> git
  bot -- "comments on pull requests" --> git
```

The one change you can see in the diagram: **one runner became two.** Build-and-test jobs, which run unreviewed pull-request code, run on a runner that holds no deploy keys. Deploy jobs run on a separate runner. That split is the fix for the two worst findings (T-CICD-06, T-CICD-20).

## Components

| Component | What it does | Version |
|---|---|---|
| **Gitea** | Code, reviews, secrets for CI, and the registry for our own npm, Python and container packages | 28.5.0 |
| **Gitea Runner** | Runs workflow jobs in containers | 6.2.1 (pinned; fixes CVE-2026-73802, the `container.options` host escape) |
| **Per-runner Docker-in-Docker** | Each runner gets its own Docker daemon as a sidecar, isolated from the host — so no job ever touches the host socket. Rootless where the machine supports it | docker 27-dind |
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

- **`main` is protected:** changes arrive by pull request, with one approval **and a passing pipeline as a required check** (T-CICD-02). The rule applies to admins too.
- **Production deploys from `main` only.** There's no branch a single person can push to production. An urgent fix opens an expedited pull request with one on-call approval, and every production deploy alerts the team (T-CICD-01). *This replaces the draft's direct-push `release/*` path.*
- **Self-registration is on, but a new account can read and write nothing** until an owner adds it to a team (T-CICD-03). The open door leads to an empty room. Closing registration waits for SSO — **[RA-009](../../security/risk-register.md)**.

Two service accounts exist. `ci-bot` publishes packages and writes build statuses; `quality-bot` comments on pull requests. **Neither is a site admin** — each holds the least role that does its job (T-CICD-04). Personal tokens expire and are reviewed when someone leaves (T-CICD-05).

## The pipeline

| Event | Runs on | What runs |
|---|---|---|
| Pull request | Build runner | Lint, unit tests, image build. **No deploy keys on this runner** |
| Merge to `main` | Build, then deploy runner | The same, then push images, then deploy to **staging** |
| Production release | Deploy runner | Deploy to **production** the exact image digest already built and tested on `main` |

- **Privileged jobs run a `make` target from `main`,** never the version in the pull request's own branch, so a pull request can't rewrite what CI runs while holding a token (T-CICD-08).
- **A fork or untrusted pull request runs no job until a maintainer approves it** (T-CICD-09).
- **Each runner builds against its own sidecar Docker daemon, never the host socket** (T-CICD-07). The sidecar is isolated from the machine; a job that escapes it lands in the sidecar, not on the host. Rootless is a one-line hardening upgrade.
- **The cluster deploys by image digest,** the exact one the pipeline built and recorded — not a moving `staging` or `release` tag (T-CICD-13, T-CICD-19). The [Helm chart](../../deploy/README.md) refuses to render without a `sha256:` digest. Signing the image is the stronger fix and waits — **[RA-007](../../security/risk-register.md)**.
- **Dependencies:** npm installs go through Verdaccio. Python installs use our registry, and our own package names can't be shadowed by a higher version on the public index (T-CICD-11).
- **Build jobs have limited network egress** — only the package proxies and the registry, so a poisoned build can't send a secret out (T-CICD-15).

## Credentials

The rule from the [credential inventory](../../security/threat-model/pipeline/credentials.md): **a secret belongs to the one job that uses it, not to the pipeline.**

| Credential | Used for | Stored in |
|---|---|---|
| Registry token (`ci-bot`) | Publishing images and packages | A CI secret available to the **publish step** only; never a build argument (T-CICD-12) |
| Production kubeconfig | Deploying to production | On the **deploy runner** only; no build or pull-request job can read it (T-CICD-06, T-CICD-20) |
| Staging kubeconfig | Deploying to staging | On the deploy runner only |
| `quality-bot` token | Commenting on pull requests | The bot's environment file; least scope that allows a comment (T-CICD-17) |
| Runner registration tokens | Adding a runner | Compose environment file |
| Product secrets (database, Redis, Keycloak, vendors, signing key) | Running Duebird | Kubernetes secrets. The signing key needs a real secret store — carried from P2 (T-IDN-18) and built in step 4 |

Gitea has no per-branch secret scope (checked in the threat model), so the separation is physical: **the secret a job shouldn't see isn't on the runner that job uses.**

## The cluster

One cluster with two namespaces, `duebird-staging` and `duebird-prod`. Each holds a full copy of Duebird — its own database, Redis, Keycloak and file store. See [ADR-010](../adr/ADR-010-kubernetes.md).

**Staging and production share one kernel and one control plane** — a weaker wall than two clusters, accepted for v1.0 on one machine — **[RA-011](../../security/risk-register.md)**. What enforces the boundary:

- Network policies **deny all traffic between the two namespaces**, and everything else not in the architecture's container diagram.
- Each namespace has its own service accounts and secrets.
- No workload runs with cluster-admin.
- The [cluster proves its network policies actually block traffic](../adr/ADR-010-kubernetes.md) when it's created, because a policy the kernel ignores is worse than none.

## Logs

Job logs stay in Gitea for now. A copy in a store the pipeline's own accounts can't erase is part of P7 — **[RA-008](../../security/risk-register.md)**.

## Day-one scanning

On from the first commit, so the habit forms before there's much code:

- **Secret scanning blocks a commit** that contains a key (gitleaks, as a [pre-commit hook](../../.pre-commit-config.yaml) and in [CI](../../platform/ci/README.md)).
- **SAST and dependency scanning run in warn-only mode** — they comment, they don't block — until the team has tuned out the noise. Turning them to blocking is a step-6 decision. Workflows in [`platform/ci/`](../../platform/ci/README.md).

## Runners

Runners are **reused between jobs**, not fresh each time, to keep the build cache. With the Docker socket gone and deploy secrets on a separate runner, a reused build runner leaks caches between jobs, not production keys. Fresh-per-job waits — **[RA-010](../../security/risk-register.md)**.

## Will it fit on 16 GB?

Docker Desktop on Windows may use half the machine's memory by default, so the real budget is **8 GB**. The second runner is lightweight; the split is about which keys a runner holds, not large extra services.

| What | Memory when idle | How we know |
|---|---|---|
| Gitea, Verdaccio, pypiserver | 285 MB | Measured |
| Kubernetes itself | 580 MB | Measured |
| Keycloak | 600 MB | Measured, in development mode |
| PostgreSQL, two Redis, file store | 100 MB | Measured, empty |
| Renderer | 200 MB | Peak from [spike 3](../02-design/spike-results/spike-3.md) |
| API, workers, scheduler, Flower, OPA, Caddy | 700 MB | **Estimate** |
| A build job | 2 GB | **Estimate** |

With **one** copy of Duebird, that's about 4.5 GB during a build. With staging and production together it's about 6 GB before any real load. It fits, with little to spare, so staging is scaled down to nothing when nobody is testing.

## The decisions in one place

| Threat | Decision | Where |
|---|---|---|
| T-CICD-01 push to prod unreviewed | Mitigate: `main`-only, expedited PR for hotfixes | This design |
| T-CICD-02 no required build check | Mitigate: passing pipeline required on `main` | This design |
| T-CICD-03 self-registration on | **Accept** with empty-by-default accounts | [RA-009](../../security/risk-register.md) |
| T-CICD-04 bots are admins | Mitigate: least role per account | This design |
| T-CICD-05 tokens never expire | Mitigate: expiry and leaver review | This design |
| T-CICD-06 every job reads every secret | Mitigate: build/deploy runner split | This design |
| T-CICD-07 socket + keys on one runner | Mitigate: isolated per-runner daemon, no host socket | This design |
| T-CICD-08 `make` from the pull request | Mitigate: privileged targets from `main` | This design |
| T-CICD-09 fork PR runs unprompted | Mitigate: approval before any job | This design |
| T-CICD-10 old runner escape | Handled by pinning runner 6.2.1 | Components |
| T-CICD-11 dependency confusion | Mitigate: our names can't be shadowed | This design |
| T-CICD-12 token as build arg | Mitigate: publish-step secret only | This design |
| T-CICD-13 / 19 mutable tag | Mitigate: deploy by digest; **accept** signing | [RA-007](../../security/risk-register.md) |
| T-CICD-14 logs erasable | **Accept**: forwarding in P7 | [RA-008](../../security/risk-register.md) |
| T-CICD-15 secret exfil by egress | Mitigate: limited build egress | This design |
| T-CICD-16 one cluster | **Accept** with namespace controls | [RA-011](../../security/risk-register.md) |
| T-CICD-17 third-party bot admin | Mitigate: least token | This design |
| T-CICD-20 one host, both keys | Mitigate: separate deploy runners | This design |
| — reused runners | **Accept**: ephemeral later | [RA-010](../../security/risk-register.md) |
