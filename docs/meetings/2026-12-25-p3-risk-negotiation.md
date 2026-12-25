# P3 pipeline risk negotiation — 2026-12-25

| | |
|---|---|
| Attendees | Tarek Mansour (platform engineer), Youssef Fahmy (AppSec), Omar Nabil (engineering manager), Hazem Wael (product manager) |
| Purpose | Decide, threat by threat, what the pipeline fixes before launch, what it accepts as a dated risk, and what waits |
| Pre-read | [Pipeline threat model](../../security/threat-model/pipeline/README.md); [risk acceptance policy](../00-inception/risk-acceptance-policy.md) |

Simulated meeting; see the briefs in [`docs/personas/`](../personas/). The threat model held 20 findings. This records only where a decision was made or argued.

## The rule that framed the meeting

Youssef opened with the policy, not the findings: **Critical risks can't be accepted.** Only a 7-day exception with a mitigation already in place, signed by Omar with AppSec agreeing. So the four Criticals weren't up for negotiation on *whether* to fix, only *how*. Tarek agreed once he saw the list was short.

## A rating Youssef changed in the room

Tarek pushed back on T-CICD-01 first, and it made Youssef re-read his own rating.

> **Tarek:** The `release/*` path is how we ship a fix at 2 a.m. when staging is green and production is on fire. Call it High, accept it for the quarter, and let me keep my hotfix path.
>
> **Youssef:** I rated it High in the threat model. Reading the bug bar again, I got it wrong. "Pushing code to production without review" is a Critical example, word for word. A branch one person can push, that deploys to production with nobody else looking, is that example. It's Critical, and Critical can't be accepted.

The threat model severity was corrected to Critical after the meeting. Catching it here, not in production, is the point of the step.

The compromise wasn't "accept it." It was a mitigation Tarek could live with: hotfixes still open a pull request and still need one approval, but on an expedited path with a single on-call reviewer, and every deploy from it alerts the channel. Tarek kept his 2 a.m. path; it just can't be a path of one.

## The four Criticals: mitigate now

| Threat | Why it can't wait | What ships instead |
|---|---|---|
| T-CICD-01 push to prod unreviewed | Bug bar Critical | Expedited PR with one on-call approval; no direct push to `release/*`; alert on every production deploy |
| T-CICD-06 every secret readable by every job | A pull-request job can read the production kubeconfig | Build/test jobs and deploy jobs run on **different runners**; the deploy runner holds the kubeconfigs, the build runner never sees them |
| T-CICD-07 one runner, Docker socket, both kubeconfigs | Any job becomes root on the host that holds production's key | No host Docker socket; images build rootless (Buildah). Deploy runner is separate, as above |
| T-CICD-20 one host holds staging and production keys | One theft takes both | Staging and production deploy from separate runners with separate credentials |

Tarek's one real objection was Buildah: "rootless builds are slower and some Dockerfiles break." Omar gave him the build-minute budget to absorb it. Nobody could defend a path from an ordinary pull request to root on the production-key host, so the socket went without much argument.

## What was accepted as a dated risk

Five risks were accepted under the policy. Each is now in the [register](../../security/risk-register.md).

| RA | Risk | Severity | Accepted by | Until |
|---|---|---|---|---|
| RA-007 | Images deploy by a mutable tag, not a signature | High | Omar + Hazem | 2027-01-24 |
| RA-008 | Pipeline logs live only in Gitea, not copied anywhere tamper-proof | Medium | Omar | 2027-03-25 |
| RA-009 | Self-registration stays on; a stranger can make a forge account | Medium | Omar | 2027-03-25 |
| RA-010 | Runners are reused between jobs, not fresh each time | Medium | Omar | 2027-03-25 |
| RA-011 | Staging and production share one cluster and one kernel | High | Omar + Hazem | 2027-01-24 |

### The two that were argued

**RA-007, signing.** Youssef wanted image signing now, to close the mutable-tag threat (T-CICD-13) at its root.

> **Tarek:** Signing means a key, a place to keep it, and something that checks it on every pull. That's a week, and it protects a registry only our own runners can reach.
>
> **Youssef:** The tag is the problem. `release` points at whatever was pushed last, and the cluster runs it. Someone who can push moves production.
>
> **Omar:** What's the smaller thing?
>
> **Youssef:** Deploy by digest, not by the moving tag. The pipeline records the exact digest it built and the cluster runs that. It's not signing, but the tag stops being the thing production trusts.

Accepted on that condition: signing waits (RA-007), but deploying by digest is a **mitigate-now** control, not a deferral. Tarek agreed; it costs him nothing.

**RA-011, one cluster.** This one Youssef recommended accepting himself.

> **Youssef:** Two clusters is the right answer and we already said so in ADR-010. It also costs 580 MB we measured and don't have. On one laptop, for v1.0, I'd accept it with eyes open rather than pretend the namespace wall is as strong as a cluster wall.

Accepted. The condition: the staging-to-production boundary is written down and what enforces it (network policy, separate service accounts, no shared cluster-admin) is named in the design, so nobody mistakes "two namespaces" for "two clusters."

## What waits, no acceptance needed

- **Self-registration (RA-009)** pairs with a mitigation that *is* done now: a new account can read and write nothing until an owner adds it to a team. The open door leads to an empty room. Hazem was fine with that; SSO is a post-launch item anyway.
- **Ephemeral runners (RA-010)** are defence-in-depth once the socket is gone and secrets are split. With those two done, a reused runner is a smaller problem, so fresh-per-job waits.

## The rest: mitigate now

Everything not above is fixed before launch, in steps 4 to 6. In short:

- Service accounts drop site-admin for the least role that works (T-CICD-04); tokens expire and are reviewed when someone leaves (T-CICD-05).
- A passing pipeline becomes a required check on `main`, with no silent bypass (T-CICD-02).
- Privileged jobs run a `make` target from `main`, never from the pull request's own file (T-CICD-08); fork and untrusted pull requests need approval before any job runs (T-CICD-09).
- Our package names can't be shadowed from the public index (T-CICD-11).
- The registry token reaches only the publish step, never as a build argument (T-CICD-12); build jobs have limited egress (T-CICD-15).
- The code-quality bot drops to the least token that lets it comment (T-CICD-17).
- Day-one scanning: secret scanning that blocks, plus SAST and dependency scanning in warn-only mode (the plan's day-one controls).

## Actions

| # | Action | Owner |
|---|---|---|
| 1 | Record RA-007 to RA-011 in the register | Youssef (done) |
| 2 | Platform design 1.0: bake in the mitigate-now decisions and link each deferral to its RA | Tarek + Youssef (done) |
| 3 | Build the platform to design 1.0 | Developers (step 4) |
| 4 | Pipeline that deploys hello-world to staging | Developers (step 5) |
| 5 | Day-one controls, then prove each mitigate-now control works | Youssef (steps 6–7) |

## One thing to carry forward

Every accepted risk here is a control that *isn't* there yet. When the controls are built in steps 4 to 6, the test in step 7 has to tell the difference between a control that works and one that only looks present. That's the whole job of the testing step — a setting that was accepted is not the same as a control that was verified.
