# The OWASP CI/CD Top 10 as a checklist

> **Model answer.** Doing the exercises? Fill this in yourself first: [P3 task 2](../../../learn/p3/task-2-threat-model-the-pipeline.md).

STRIDE finds threats from the parts of the system. A checklist catches what a blank-page pass misses, because someone else already learned it the hard way. We use the [OWASP Top 10 CI/CD Security Risks](https://owasp.org/www-project-top-10-ci-cd-security-risks/) (CICD-SEC-1 to -10). Every risk below is checked against the [drafted platform](../../../docs/03-platform/platform-design.md) and linked to our [threats](threats.md).

| Risk | Present in the draft? | Our threats |
|---|---|---|
| **1 — Insufficient flow control** | **Yes.** `release/*` lets one person deploy to production; no required passing-build check on merge | T-CICD-01, T-CICD-02, T-CICD-18 |
| **2 — Inadequate identity and access management** | **Yes.** Self-registration on; two bots are site admins; tokens don't expire | T-CICD-03, T-CICD-04, T-CICD-05 |
| **3 — Dependency chain abuse** | **Yes.** The public index is an extra index, so our own package names can be shadowed | T-CICD-11 |
| **4 — Poisoned pipeline execution** | **Yes.** `make` uses the pull request's own file; a fork PR runs on a label (CVE-2026-94205) | T-CICD-08, T-CICD-09, T-CICD-18 |
| **5 — Insufficient pipeline-based access controls** | **Yes.** One runner takes every job with the host Docker socket and both kubeconfigs | T-CICD-07, T-CICD-20 |
| **6 — Insufficient credential hygiene** | **Yes, the worst of them.** Every secret is readable by every job; the registry token is a build arg | T-CICD-06, T-CICD-12, T-CICD-15 |
| **7 — Insecure system configuration** | **Yes.** One long-lived runner with the socket; a stale runner image would add CVE-2026-73802 | T-CICD-07, T-CICD-10, T-CICD-16 |
| **8 — Ungoverned use of third-party services** | **Yes.** The code-quality bot holds a site-admin token, its use unlogged | T-CICD-17 |
| **9 — Improper artifact integrity validation** | **Yes.** The cluster deploys a mutable tag; no signing | T-CICD-13, T-CICD-19 |
| **10 — Insufficient logging and visibility** | **Yes.** Job logs live only in Gitea, erasable by whoever takes it over | T-CICD-14 |

**All ten are present.** That isn't a failure of the draft — it's what a first pipeline looks like before security reads it, which is exactly why this step exists. The platform is small and on one laptop, so several of these are cheaper to fix here than they'd ever be again.

## The shape of it

Most of the ten come back to **two roots**:

1. **Nothing separates trusted from untrusted code before it runs.** A pull request, a fork, a `release/*` push and a reviewed merge all reach the same runner with the same secrets. Risks 1, 4 and part of 6 are all this.
2. **One identity, or one host, holds everything.** Admin bots, both kubeconfigs on one runner, one secret scope for all jobs. Risks 2, 5, 6 and 7 are all this.

Fixing the two roots — a reviewed path that's the *only* path to production, and least privilege for every job, host and token — closes most of the list. That's the case AppSec brings to the step-3 meeting. The platform engineer will argue cost and time for each; the ones that wait become dated [risk acceptances](../../risk-register.md).
