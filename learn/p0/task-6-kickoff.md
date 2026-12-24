# Task 6 — Hold the kickoff

**Your role.** You have good rules. They're worth nothing until the people who must follow them agree.

**Why now.** The team starts writing requirements next. Rules agreed today shape that work. Rules added later feel like punishment.

## Read first

Your files from tasks 2 to 5, and [working with AI colleagues](../ai-colleagues.md).

## Do it

1. Write a **security Definition of Done**: up to seven checks that a piece of work must pass before it counts as finished. Each must be a clear yes or no.
2. Decide **which work each check applies to.** Does a new button colour need the same checks as a refund?
3. Prepare the meeting. You'll propose three things:
   - your Definition of Done
   - your deadline for High bugs
   - that **every** user must set up two-step sign-in (MFA) on the first day
4. For each, write down what you'd accept instead, and what you won't give up.
5. **Hold the meeting** with the meeting prompt. Play it against Hazem Wael, the product manager.
6. Write the notes: proposal, objection, decision, owner. Save as `my-work/p0-6-kickoff.md`.

## Tips

- "Security was considered" isn't a check. Nobody can fail it.
- If every small change needs ten checks, people learn to tick boxes without reading them. Then they do the same on the change that matters.
- **Listen for objections that are right.** Hazem knows things about users that you don't.
- If you give something up, get something back: a time limit, a smaller group, or another control.

## Stuck? Learn it here

- [Security standards, metrics and governance](https://www.microsoft.com/en-us/securityengineering/sdl/practices/security-program-management), Microsoft: how bug bars, baselines and exceptions fit together.

## Done when

- [ ] Each check in your Definition of Done can be answered with yes or no.
- [ ] At least one of your proposals changed in the meeting.
- [ ] Every decision has an owner, and any accepted risk has an end date.

## Ask for a review

```text
The guide is learn/p0/task-6-kickoff.md and my file is my-work/p0-6-kickoff.md.
You're a developer who wants to go home. Show me how you'd pass my Definition of Done
without making anything safer. Then tell me what I gave away too cheaply in the meeting.
Don't open docs/meetings/ or docs/00-inception/security-definition-of-done.md.
```

## Model answer

[Definition of Done](../../docs/00-inception/security-definition-of-done.md) and [our kickoff notes](../../docs/meetings/2026-12-15-p0-kickoff.md). AppSec lost one argument there and was better off for it.

## You've finished P0

You know what matters, what "secure enough" means and who decides. Next, [P1](../p1/README.md) turns Duebird's features into requirements.
