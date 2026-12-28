# P5 — Testing

**Where we are.** Duebird is built. The scanners run on every pull request, the threat model is written, and the security criteria from P1 have tests next to the code. A release is close. Before it goes out, someone has to attack the running product and see what actually holds.

**Your role.** You're the AppSec engineer. In P4 you reviewed code and kept the scanners honest — looking *in* at the source. Now you turn around and look *at* the running system from the outside, the way an attacker would: with a signed-in session, a proxy, and a list of promises to break. You run the dynamic tests, write the findings up with evidence, and make a go / no-go call for the release.

**Why now.** A scanner reads code; it can't log in, hold a session, chain three requests, or tell that two tenants can see each other. Some bugs only appear when the whole system is running and answering real HTTP. This is the phase that finds them — and the last cheap place to find them before a customer does.

## The big idea of P5

No single technique sees everything. The job is to know what each one catches and, more importantly, what each one **misses**, so nothing falls in the gap between them.

| | Reads | Good at | Blind to |
|---|---|---|---|
| **SAST** (static) | source code | logic, injection sinks, auth checks in code | whether a path is reachable; config and infra; running behaviour |
| **DAST** (dynamic) | the running app over HTTP | auth/access control, SSRF, resource limits, real multi-step abuse | anything it can't reach from outside; source-only mistakes |
| **SCA** (dependencies) | the lockfile / SBOM | known-vulnerable libraries | your own code; config |
| **IAST** (instrumented) | the app from inside while it runs | ties a request to the line it reached | needs instrumentation; coverage only where tests go |

P5 is where DAST takes the lead, with the others filling its gaps. The capstone is a real dynamic hunt against the deliberately-broken training edition.

## Tasks

| # | Task | You produce |
|---|---|---|
| 1 | [Set up the range](task-1-set-up-the-range.md) | The training stack running behind a proxy you can replay from |
| 2 | [Know your tools](task-2-know-your-tools.md) | A one-page map of SAST / DAST / SCA / IAST for Duebird, and what each would have caught |
| 3 | [Write tests from the criteria](task-3-write-tests-from-criteria.md) | Executable checks for five `SC-*` / `AB-*` criteria |
| 4 | [The dynamic hunt (capstone)](task-4-the-dynamic-hunt.md) | Your own findings, each with a request/response you can replay |
| 5 | [The test report and go / no-go](task-5-the-test-report-and-go-no-go.md) | A security test report and a release decision against the bug bar |

**Short on time?** Do tasks 1 and 4. They are the phase.

## Before you start

- **Use the training edition.** This phase has you attack a build with real, planted weaknesses. Run it from [`app/README.md`](../../app/README.md) ("Try it"). The clean edition (`main`) is the control: when you doubt a finding, run the same request there and compare.
- **Read the test plan you're executing:** [`security/test-plan/`](../../security/test-plan/README.md), the [security criteria](../../docs/01-requirements/user-stories.md), and the [bug bar](../../docs/00-inception/bug-bar.md) for ratings.
- **You need** Docker, Node 22, and an intercepting proxy (Burp Community or OWASP ZAP — both free).
- **Work on your own branch,** and keep everything you capture in `my-work/`.

**Authorised testing only.** You're attacking your own machine, a product you're building, on `localhost`. That's the only place any of this is allowed. The same requests against a system you don't own are a crime, not a lesson.

## A note on the model answer

Task 4's model answer is the [security test report](security-test-report.md) — the findings with their evidence. It lives on the **clean edition (`main`) only**, on purpose: if the answers shipped next to the vulnerable build you hunt on, there'd be nothing left to find. Do the hunt first. Open the report to compare, the way P4 does with its code-review model answer.
