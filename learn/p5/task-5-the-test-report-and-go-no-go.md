# Task 5 — The test report and go / no-go

## Your role

The hunt is done. Now you write the thing the organization actually acts on: a security test report that a developer can fix from, a manager can plan from, and a release manager can decide from. Then you make the call — ship, or don't — and you own it.

## Why now

Findings that live in your notes change nothing. A report turns them into work and into a decision. The go / no-go is where security stops being advice and becomes accountable: you say "this ships" or "this waits," against a bar that was agreed before anyone was under deadline pressure.

## Read first

- Your findings from task 4.
- The [bug bar](../../docs/00-inception/bug-bar.md) — severities, the crown-jewel floor, and the **fix deadlines**.
- The [Definition of Done](../../docs/00-inception/security-definition-of-done.md) and the [risk register](../../security/risk-register.md) — where accepted and deferred risks are recorded.

## Do it

Save as `my-work/p5-5-report.md`.

1. **Write the report, in this order:**
   - **Summary** — what you tested, what you found, and the headline: how many of each severity. Written for someone who reads only this.
   - **Scope and method** — the edition and version, the roles and tenants you used, the tool (your proxy), and plainly: this was black-box dynamic testing, authorised, on `localhost`.
   - **Findings** — one per finding, each with: a title, a severity with a one-line bug-bar justification, who it hurts, a **replay** (the request and response), what the contract expected, and the smallest fix that restores the promise. Order by severity, worst first.
   - **What this method could not cover** — the honest part. The classes of weakness dynamic testing structurally can't see here (things in config, in dependencies, in logs that don't show, in downloaded files), and the findings you suspected but couldn't reach from outside. Say who *should* cover each: a scanner, a code review, a config check.
   - **Recommendation** — go / no-go, with conditions.
2. **Make the go / no-go call.** Line every finding up against the bug bar's deadlines. Then write the decision as a rule, not a mood: e.g. "no release while any High is open; Mediums may ship with a dated risk-register entry and an owner." Name what blocks, what ships with a follow-up, and what's accepted.
3. **Route the gaps.** For each thing DAST couldn't cover, write the one-line handoff: the test that should exist, the scanner that should be blocking (not warn-only), or the review that should catch it. This is the P5 lesson made into work items.
4. **Write the three-line executive version** a non-engineer could read and act on.

## Tips

- **Severity is a rule, not a vote.** Quote the bug bar. If your rating differs from the raw CVSS by more than a level, say why in a sentence — the bar asks for exactly that.
- **The crown-jewel floor catches people.** Anything touching money movement, tenant isolation, secrets, the pipeline or the audit trail is at least High, whatever a scanner scored it.
- **A fix is behaviour, not a diff.** You're black-box; write "reject a state-changing request with no `Origin`," not a line of code. The developer owns the diff.
- **"No findings in area X" is a sentence worth writing** — but only if you looked. Say what you checked and found fine, so the gap between "safe" and "untested" is visible.
- **Don't let "couldn't reach it" read as "safe."** They're opposite conclusions. The report must keep them apart, or the next person trusts a gap.
- **A no-go needs a path to go.** "Not yet, because X; ship when X is fixed and retested" is a decision. "No" alone isn't.

## Stuck? Learn it here

- [Penetration Testing Execution Standard — reporting](http://www.pentest-standard.org/index.php/Reporting), PTES: what a finding needs to be actionable.
- [WSTG — reporting](https://owasp.org/www-project-web-security-testing-guide/stable/6-Reporting/), OWASP: structure and tone for a test report.
- [CVSS v4.0 specification](https://www.first.org/cvss/v4-0/specification-document), FIRST: the input your bug bar adjusts — not the final word.
- The [bug bar](../../docs/00-inception/bug-bar.md) itself: the final word, for Duebird.

## Done when

- [ ] Every finding has a severity that quotes the bar, a replay, and a smallest fix.
- [ ] The go / no-go is a rule anyone could apply to the same findings and reach your answer.
- [ ] The report separates "tested and safe" from "couldn't test from here," clearly.
- [ ] Each uncovered class has a named owner: a test, a scanner, or a reviewer.
- [ ] A non-engineer could read your summary and know what to do.

## Ask for a review

```text
The guide is learn/p5/task-5-the-test-report-and-go-no-go.md and my file is my-work/p5-5-report.md.
Play a release manager under deadline. Push on every "blocking": is it blocking under
docs/00-inception/bug-bar.md, or is that my opinion? Then play a developer and tell me which
fix I described too vaguely to act on. Finally, point to any place I let "couldn't reach it"
sound like "it's safe." Don't rewrite the report.
```

## You've finished P5

You stood up a target, learned where each testing technique sees and where it's blind, turned criteria into tests, hunted a running system for real, and turned what you found into a decision someone can stand behind. The [security test report](security-test-report.md) on `main` is the model answer to the hunt — compare, then write down which of your misses share a cause.

Next, P6 takes a release out the door and watches it in production.
