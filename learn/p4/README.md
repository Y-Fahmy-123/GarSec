# P4 — Implementation

**Where we are.** The design is agreed, the threats are known, and a commit can travel to staging. Now the team writes Duebird, one sprint at a time.

**Your role.** You're the AppSec engineer. The developers write the features. You make the safe way the easy way, keep the scanners honest, check that each promise from P1 and P2 is kept in the code, and review the pull requests that could hurt someone.

**Why now.** A mistake found in a pull request costs a comment. The same mistake after launch costs a fix, a release, and perhaps a letter to customers.

## Tasks

| # | Task | You produce |
|---|---|---|
| 1 | [Paved roads and secure coding](task-1-paved-roads.md) | A small feature that uses all the shared protections, and what each one prevents |
| 2 | [CI/CD and supply-chain security](task-2-supply-chain.md) | A map of what each scanner sees, and a parts list for one image |
| 3 | [Trace criteria to code](task-3-trace-criteria.md) | Proof, or not, that five security criteria are met |
| 4 | [The AppSec review loop](task-4-review-loop.md) | Review comments on four real findings |
| 5 | [Secure code review (capstone)](task-5-secure-code-review.md) | Your findings on ~20 planted vulnerabilities in the `training` edition |

**Short on time?** Do tasks 1 and 4. They cover building safely and reviewing well. The capstone (task 5) is the one to make time for if you only do one hands-on review.

## Before you start

Read [`app/CLAUDE.md`](../../app/CLAUDE.md), the team's coding rules, and the [Definition of Done](../../docs/00-inception/security-definition-of-done.md). Both fit on a page.

**You need** Docker and Node 22. Install the API's packages and check that its tests pass before you change anything:

```text
cd app/services/api
npm ci
npm test
```

**Work on your own branch.** Some tasks ask you to break a protection on purpose, to see which test notices. Do that on a throwaway branch in your fork, and never merge it.

**Which files to avoid.** Each guide names its model answer at the end. For task 2 that includes `platform/ci/README.md`, and for task 3 `security/test-plan/`.
