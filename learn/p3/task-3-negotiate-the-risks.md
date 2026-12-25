# Task 3 — Run the risk negotiation

## Your role

You're the AppSec engineer. You have 20 pipeline threats and a platform engineer who wants to launch. You can't fix everything before launch, and you don't get to decide what waits — the business does. Your job is to walk in with a recommendation for each finding, argue it, and come out with a record: fix now, accept as a dated risk, or defer with a mitigation.

## Why now

A threat model that ends in a list of problems changes nothing. The decision — and who owns it, and when it expires — is what turns a finding into either a fix or an honest, recorded bet.

## Read first

- Your [pipeline threat model](../../security/threat-model/pipeline/README.md) (or your own, from task 2).
- The [risk acceptance policy](../../docs/00-inception/risk-acceptance-policy.md). This is the rulebook for the meeting. Read the "who can accept, and for how long" table before anything else.
- The [bug bar](../../docs/00-inception/bug-bar.md), for what counts as Critical.
- An earlier negotiation, for the shape of it: the [P2 spike readout](../../docs/meetings/2026-12-23-p2-spike-readout.md).

## Do it

1. **Sort your 20 threats by severity.** Mark every Critical.
2. **For each Critical, check the policy.** Can it be accepted? If not, it's not a negotiation about *whether* to fix — only *how*. Write the mitigation that makes the business need work anyway.
3. **For each High and Medium, write your recommendation:** fix now, or accept. If accept, you need all of: a reason, compensating controls, an owner who can fund the fix, the right approver, and an expiry within the policy's limit.
4. **Role-play the meeting.** Use the [platform engineer's brief](../../docs/personas/platform-engineer.md) against yourself, or have the AI play him with that brief. Let him push. When he's right about cost, find the smaller control that still closes the threat.
5. **Write two things:** meeting notes (what was decided and what was argued), and the risk-register entries for everything accepted. Save them in `my-work/`.

## Tips

- **Critical can't be accepted.** If you find yourself writing a risk acceptance for a Critical, either your rating is wrong or your mitigation is. Re-read the bug bar.
- **"Accept" is not "ignore".** Every acceptance needs compensating controls and an end date. An acceptance with no expiry is a permanent hole with a note on it.
- **Separate the fix from the deferral.** Often the right answer is "fix the cheap core now, accept the expensive extra." The socket comes out now; fresh-per-job runners can wait. Say both.
- **The person who'd do the fix can't be the only one who accepts the risk.** That's in the policy for a reason.
- **Watch for a rating you got wrong.** If the platform engineer's pushback makes you re-read the bug bar and change a severity, that's the step working, not a mistake.

## Stuck? Learn it here

- [FIRST CVSS v4 calculator](https://www.first.org/cvss/calculator/4-0): score a finding to record as an input.
- [NIST risk response (accept, mitigate, transfer, avoid)](https://csrc.nist.gov/glossary/term/risk_response): the four things you can do with a risk, and what "accept" actually means.

## Done when

- [ ] Every Critical is fixed-now, with a named mitigation. None is accepted.
- [ ] Every acceptance has a reason, compensating controls, an owner, an approver allowed by the policy, and an expiry within the limit.
- [ ] Your notes record at least one point that was actually argued, and who gave way.
- [ ] Someone reading only the register, months later, would understand each bet and when it comes due.

## Ask for a review

Use the prompt in [working with an AI reviewer](../ai-reviewer.md) with this task part:

```text
Task: I ran the pipeline risk negotiation. Files: my-work/p3-meeting-notes.md
and my-work/p3-risk-acceptances.md.
Check especially:
- Did I accept anything the policy says I can't (any Critical)?
- Does every acceptance have compensating controls and an expiry within the limit?
- Is the approver allowed to accept at that severity?
- Where did I just agree with the platform engineer instead of finding a smaller control?
```

## Model answer

The [negotiation notes](../../docs/meetings/2026-12-25-p3-risk-negotiation.md), [RA-007 to RA-011](../../security/risk-register.md), and [platform design 1.0](../../docs/03-platform/platform-design.md).
