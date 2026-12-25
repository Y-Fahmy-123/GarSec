# Pipeline — data flow and threats

> **Model answer.** Doing the exercises? Draw and fill in your own first: [P3 task 2](../../../learn/p3/task-2-threat-model-the-pipeline.md).

The pipeline as a system of its own. The question throughout: **can anything that isn't reviewed, signed code reach production?**

## Data flow diagram

```mermaid
flowchart LR
  E1[/"E1 Developer"/]
  E2[/"E2 Public npm<br/>and PyPI"/]
  subgraph platform ["Platform (Compose)"]
    P1(("P1 Gitea:<br/>code, reviews,<br/>registry"))
    P2(("P2 Runner"))
    P3(("P3 Package<br/>proxies"))
    D1[("D1 CI secrets")]
    D2[("D2 Image and<br/>package registry")]
  end
  subgraph cluster ["Kubernetes (kind)"]
    P4(("P4 Staging<br/>namespace"))
    P5(("P5 Production<br/>namespace"))
  end
  bot[/"E3 Code-quality<br/>bot"/]
  E1 -- "push, pull request, review" --> P1
  P1 -- "job, and its secrets" --> P2
  D1 -- "secrets" --> P2
  P2 -- "status, logs, images" --> P1
  P2 -- "install dependencies" --> P3
  P3 -- "proxied packages" --> E2
  P2 -- "push image" --> D2
  P2 -- "helm upgrade" --> P4
  P2 -- "helm upgrade" --> P5
  P4 -- "pull image" --> D2
  P5 -- "pull image" --> D2
  bot -- "admin token, comments" --> P1
```

Squares with slanted sides are outside parties, circles are processes, cylinders are stores. Boxes are trust boundaries.

### Trust boundaries

| Boundary | What changes there | What crosses it |
|---|---|---|
| **Developer to Gitea** | Unreviewed code becomes a change the pipeline will act on | Pushes, pull requests |
| **Gitea to runner** | A job definition — which may come from an unmerged branch — starts running, holding secrets | Jobs, secrets |
| **Runner to public registries** | A name we ask for is resolved by someone outside | Package downloads |
| **Platform to cluster** | A built artifact becomes a running service | Deployments, images |
| **Staging to production** | One namespace's blast radius is supposed to end | Nothing, by design |

## Coverage

Each cell is a threat number, or a letter for the reason there isn't one. `·` means the category doesn't apply.

| Element | What only it holds or does | S | T | R | I | D | E |
|---|---|---|---|---|---|---|---|
| **E1** Developer | Pushes code the pipeline trusts | 03 | · | 14 | a | b | 01 |
| **E2** Public registries | Resolve names we don't own | 11 | · | c | d | e | · |
| **E3** Code-quality bot | A third party holding an admin token | 17 | · | f | 17 | g | 17 |
| **P1** Gitea | The one place that says who may do what | 04 | 02 | 14 | 06 | h | 03 |
| **P2** Runner | Runs everyone's code on one host | i | 07 | j | 09 | k | 09 |
| **P3** Package proxies | Decide where a name resolves | 11 | 11 | l | m | n | o |
| **D1** CI secrets | Every password the pipeline holds | · | p | q | 06 | r | · |
| **D2** Registry | What the cluster agrees to run | · | 13 | s | t | u | · |
| **P4** Staging | A full copy of Duebird, deployed on merge | v | 07 | w | x | y | 16 |
| **P5** Production | The real thing | v | 13 | 14 | x | y | 16 |

**Reasons:** **a** A push is visible to the team; stealing unpublished code is covered by T-CICD-04. **b** One developer can't deny the team the forge; see T-CICD-07 for the runner. **c** Not applicable to a package source. **d** A dependency's content is T-CICD-11. **e** An outage of the public registry stops a build, not production; proxies cache (ADR in P3 step 4). **f** The bot's comments are signed by it. **g** A noisy bot is a nuisance, not an outage. **h** Gitea being down stops deploys; it's a single service by design, covered by operations in P7. **i** The runner's own identity to Gitea is the registration token (T-CICD-07 covers its reuse). **j** What ran is in the job log, as far as T-CICD-14 allows. **k** One runner for everything is a denial-of-service on itself: see T-CICD-07. **l** Proxied installs are logged by the proxy. **m** A proxy sees only package names, not secrets. **n** See **e**. **o** A proxy runs no job code. **p** Tampering with a secret's value is T-CICD-06. **q** Secrets don't act; they're read (T-CICD-06). **r** Losing a secret stops a deploy, not production. **s** Every push to the registry is logged, as far as T-CICD-14 allows. **t** Image contents are readable by anyone who can pull; that's the point of a registry, and it's private (RA-001 network). **u** Registry down stops deploys. **v** A namespace doesn't sign in anywhere. **w** In-cluster actions are the product's audit trail, not the pipeline's. **x** Reading inside a namespace is the product threat model's job. **y** A namespace outage is operations (P7).

The product's own threats inside each namespace (tenant isolation, money, and so on) are in the [product threat model](../README.md). This file stops at the namespace boundary.

> **T-CICD-01 was re-rated after step 3.** The threat model first rated it High. The bug bar lists "pushing code to production without review" as a **Critical** example, word for word, so it's Critical — which, under the [risk-acceptance policy](../../../docs/00-inception/risk-acceptance-policy.md), means it can't be accepted and had to be mitigated. See the [negotiation notes](../../../docs/meetings/2026-12-25-p3-risk-negotiation.md).

## Threats, per element

| ID | Element | STRIDE | Threat | Severity | AppSec rec. | Handled by |
|---|---|---|---|---|---|---|
| T-CICD-01 | E1 | E | A developer pushes to a `release/*` branch, which deploys straight to production with no review. One person ships to production alone | **Critical** | Mitigate | SC-CICD-1.1 |
| T-CICD-02 | P1 | T | `main` requires one approval, but no passing-pipeline check is wired as required, so a change merges without a green build; admins bypass the rule entirely | High | Mitigate | SC-CICD-1.2 |
| T-CICD-03 | E1, P1 | S, E | Self-registration is on (checked: `DISABLE_REGISTRATION = false`). A stranger makes an account on the internal forge and starts probing | Medium | Mitigate | SC-CICD-2.1 |
| T-CICD-04 | P1 | S, E | `ci-bot` and `quality-bot` are **site admins**. A leak of either token is total control of the forge, the registry and every secret | High | Mitigate | SC-CICD-2.2 |
| T-CICD-05 | E1 | S | A contractor leaves; their personal access token still works, because tokens have no expiry and nobody revokes them | High | Mitigate | SC-CICD-2.3 |
| T-CICD-06 | D1 | I | Every CI secret — the registry token and **both kubeconfigs** — is an organization secret handed to **every job, on every branch**. Gitea has no per-branch or per-environment secret scope (checked: no environments API). A pull-request job, running unreviewed code, can read the production kubeconfig | Critical | Mitigate | SC-CICD-6.1, SC-CICD-5.1 |
| T-CICD-07 | P2 | T, E, D | One long-lived runner takes every job and mounts the host's Docker socket (checked: `/var/run/docker.sock` is in the job). Any job is root on the runner host, which also holds the production kubeconfig and every other job's files | Critical | Mitigate | SC-CICD-5.2, SC-CICD-7.1 |
| T-CICD-08 | E1, P2 | E | A build runs `make <target>`, and the `Makefile` comes from the pull-request branch. A contributor rewrites the target and runs their code in a job that holds the registry token — poisoned pipeline execution | High | Mitigate | SC-CICD-4.1 |
| T-CICD-09 | P2 | E, I | Gitea Actions ran a fork pull request's own workflow on the shared runner after a maintainer merely **labelled** it, with no approval gate (CVE-2026-94205). The fork's code runs next to secrets | High | Mitigate | SC-CICD-4.2 |
| T-CICD-10 | P2 | E | A runner built from the old `gitea/act_runner` image (before 3.0.0) lets a workflow's `container.options` enter host namespaces and become root on the host, even with privileged mode off (CVE-2026-73802). **Handled by the component choice:** the design pins `gitea/runner` 6.2.1, which is fixed (checked: `--pid=host --cap-add=ALL` in a job did not reach the host) | High | Mitigate | SC-CICD-7.2 |
| T-CICD-11 | E2, P3 | S, T | Python installs name our registry first and the public one as an extra index. Someone publishes `duebird-pdf-common` on public PyPI with a higher version, and the build fetches theirs — dependency confusion | High | Mitigate | SC-CICD-3.1 |
| T-CICD-12 | D1 | I | The registry token is passed as a Docker build argument, so it's baked into an image layer and readable by anyone who can pull the image | High | Mitigate | SC-CICD-6.2 |
| T-CICD-13 | D2 | T | Images carry a mutable `staging` or `release` tag, and the cluster deploys whatever that tag points to. Anyone who can push the tag changes what production runs, with no signature to check | High | Mitigate | SC-CICD-9.1 |
| T-CICD-14 | P1, P5 | R | Job logs stay only in Gitea. Someone who takes over the forge deletes the run, the repo, or the log, and erases how they got in | Medium | Mitigate | SC-CICD-10.1 |
| T-CICD-15 | D1 | I | The runner masks a secret and its base64 form in logs (checked). But a job can still send a secret to an outside address, because the runner has open egress | High | Mitigate | SC-CICD-6.3, SC-CICD-5.1 |
| T-CICD-16 | P4, P5 | E | Staging and production are two namespaces in **one** cluster, one kernel, one control plane. A container escape or a cluster-admin mistake in staging reaches production | High | Mitigate | ADR-010, SC-CICD-7.3 |
| T-CICD-17 | E3 | S, I, E | The code-quality bot is a third-party service holding a site-admin token. If it's compromised or turns malicious, it has the forge. Nobody governs what it does with the token | High | Mitigate | SC-CICD-8.1 |

## Threats, per interaction

A second pass over flows that cross a trust boundary.

| ID | Flow | STRIDE | Threat | Severity | AppSec rec. | Handled by |
|---|---|---|---|---|---|---|
| T-CICD-18 | Developer → Gitea → runner | E | The gap between "code a human approved" and "code that ran" is wide: approval is on the merge, but the pipeline also runs on pull requests and on `release/*` pushes, which no one reviews. The thing that deploys isn't the thing that was approved | High | Mitigate | SC-CICD-1.1, SC-CICD-4.1 |
| T-CICD-19 | Runner → registry → cluster | T | A build pushes a mutable tag; the cluster pulls it moments later. Nothing between the two checks that the image is the one that was built from reviewed code | High | Mitigate | SC-CICD-9.1 |
| T-CICD-20 | Platform → both namespaces | E | The runner holds both kubeconfigs, so the single most valuable thing to steal from the pipeline is the runner host — one target gives staging and production at once | Critical | Mitigate | SC-CICD-5.2, SC-CICD-6.1 |

## New security criteria this raises

These are proposed in this threat model and belong in the pipeline's own requirements, written up in step 3. They use a `SC-CICD-*` prefix grouped by the OWASP risk they answer ([mapping](cicd-top-10.md)).

| Criterion | In short | Threats |
|---|---|---|
| SC-CICD-1.1 | Production deploys only from `main`, after review; no deploy from a branch a single person can push | T-CICD-01, T-CICD-18 |
| SC-CICD-1.2 | A passing pipeline is a required check for merge; the rule has no silent bypass | T-CICD-02 |
| SC-CICD-2.1 | Self-registration off; accounts are added, not self-made | T-CICD-03 |
| SC-CICD-2.2 | Service accounts hold the least role that works, never site admin | T-CICD-04, T-CICD-17 |
| SC-CICD-2.3 | Tokens expire and are reviewed when someone leaves | T-CICD-05 |
| SC-CICD-3.1 | Our package names can't be shadowed from a public index | T-CICD-11 |
| SC-CICD-4.1 | A pull-request job runs no file the pull request can rewrite in a privileged context | T-CICD-08, T-CICD-18 |
| SC-CICD-4.2 | A fork or untrusted pull request needs explicit human approval before any job runs | T-CICD-09 |
| SC-CICD-5.1 | A job's network egress is limited to what it needs | T-CICD-06, T-CICD-15 |
| SC-CICD-5.2 | No single job or host holds both staging and production deploy rights | T-CICD-07, T-CICD-20 |
| SC-CICD-6.1 | A secret is scoped to the one job that uses it, not the whole pipeline | T-CICD-06, T-CICD-20 |
| SC-CICD-6.2 | Secrets are never build arguments or baked into image layers | T-CICD-12 |
| SC-CICD-6.3 | Masking isn't the control; a job that doesn't need a secret can't read it | T-CICD-15 |
| SC-CICD-7.1 | The runner doesn't mount the host Docker socket | T-CICD-07 |
| SC-CICD-7.2 | The runner is a current, patched version | T-CICD-10 |
| SC-CICD-7.3 | The staging-to-production boundary is stated, and what enforces it is named | T-CICD-16 |
| SC-CICD-8.1 | A third-party service holds the least token that works, and its use is logged | T-CICD-17 |
| SC-CICD-9.1 | The cluster runs only images it can verify, by digest or signature, not a mutable tag | T-CICD-13, T-CICD-19 |
| SC-CICD-10.1 | Pipeline logs are copied somewhere the pipeline's own accounts can't erase | T-CICD-14 |
