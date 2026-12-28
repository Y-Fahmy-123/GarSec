# Task 2 — Know your tools

## Your role

A manager asks you to "run a security scan." There is no such single thing. You decide which techniques Duebird needs, what each one can and can't see, and where the gaps between them are — because a bug that no technique covers is a bug that ships.

## Why now

Buying or running a tool is easy. Knowing what it *doesn't* tell you is the whole skill. If you believe a green DAST run means "secure," you'll ship the half of the findings DAST can't reach.

## Read first

- [`platform/ci/README.md`](../../platform/ci/README.md) — which checks already run on every pull request, and whether they block or only warn. (This is also the P4 task-2 model answer, so skim it, don't study it.)
- The [P5 overview table](README.md#the-big-idea-of-p5).
- Your own test plan from P2, [`security/test-plan/`](../../security/test-plan/README.md).

## Do it

Save as `my-work/p5-2-tools.md`.

1. **Define the four, in your own words,** against Duebird — one or two sentences each, naming a real part of this product:
   - **SAST** — reads the source. (What in `app/services/api/src` would it read?)
   - **DAST** — drives the running app over HTTP. (What does it need that SAST doesn't? A running stack, a session.)
   - **SCA** — reads the dependency list and SBOM. (Where is Duebird's? What does it compare against?)
   - **IAST** — watches the app from inside while tests drive it. (What does it add over DAST alone?)
2. **Map each to a Duebird concern.** Take six things this product must get right — pick from: tenant isolation, a vulnerable library, an SSRF guard on outbound calls, a secret in CI, a missing audit log, an unbounded list, a weak signing key, a CSRF defence. For each, write **which technique is most likely to catch it, and which would miss it and why.**
3. **Find the gaps.** Name two kinds of problem that **no** automated technique in your list would reliably catch on its own. (Hint: think about business logic, and about a control that is present but set to the wrong value.)
4. **Place DAST honestly.** Write three Duebird weaknesses DAST is strong at, and three it is structurally blind to. Say *why* for each — "can't reach it from HTTP," "it's in a config file," "the effect is in a downloaded file, not the response," and so on.
5. **One paragraph:** if you could run only two of the four on Duebird, which two, and what you'd accept the risk of missing.

## Tips

- "Static vs dynamic" is the first cut: does the tool need the app *running*? SAST and SCA don't; DAST and IAST do.
- A control can be **present and wrong**. A tool that checks "is there an SSRF block-list?" passes; it won't tell you a range was quietly deleted from it. That's a gap only a test or a careful reviewer closes.
- The **absence** of something — a log line that should be written and isn't — is nearly invisible to a tool that looks at responses. Decide who catches that.
- DAST shines on access control because it can *be* different callers. It's weak on anything whose effect never shows up in an HTTP response.
- Warn-only is not caught. If a scanner flags something but nothing turns red, treat it as "not caught" until a human reads it.

## Stuck? Learn it here

- [OWASP DevSecOps Guideline — testing types](https://owasp.org/www-project-devsecops-guideline/latest/00b-Overview), OWASP: SAST/DAST/IAST/SCA, each in a paragraph.
- [Vulnerability scanning tools](https://owasp.org/www-community/Vulnerability_Scanning_Tools), OWASP: the landscape, without the sales pitch.
- [SCA / dependency management](https://cheatsheetseries.owasp.org/cheatsheets/Vulnerable_Dependency_Management_Cheat_Sheet.html), OWASP: what SCA is for.
- [CI/CD Security — OWASP Top 10](https://owasp.org/www-project-top-10-ci-cd-security-risks/): the class of problem that lives in the pipeline, not the app, and that DAST never sees.

## Done when

- [ ] Each of the four is defined against a real part of Duebird, not in the abstract.
- [ ] Your map shows, for six concerns, a catcher and a misser with a reason.
- [ ] You named two problems no automated technique reliably catches.
- [ ] You can defend your "only two" choice.

## Ask for a review

```text
The guide is learn/p5/task-2-know-your-tools.md and my file is my-work/p5-2-tools.md.
Challenge my mapping: for each concern where I said a technique "catches" it, give me a
version of the bug that the SAME technique would miss. Then ask me which of my four tools
would be fooled by a control that's present but set to a wrong value.
```

## Model answer

No single file — the real answer is your reasoning, which task 4 then tests for real. The CI map in [`platform/ci/README.md`](../../platform/ci/README.md) tells you which techniques Duebird actually runs today and which are only advisory. The P5 [security test report](security-test-report.md) (on `main`) ends with a reconciliation of what the dynamic hunt caught, missed, and couldn't reach — compare your gap analysis to it *after* task 4.
