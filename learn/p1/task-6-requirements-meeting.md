# Task 6 — Hold the requirements meeting

**Your role.** You've added work to somebody else's plan. Now you have to explain why it's worth it, and accept when it isn't.

**Why now.** After this meeting the design starts. What isn't agreed today will probably not be built.

## Read first

Your files from tasks 1 to 5, and [working with AI colleagues](../ai-colleagues.md).

## Do it

1. Choose **five topics** where you expect resistance. Include:
   - a limit from task 4
   - MFA before every refund
   - **referral credit:** a script could create fake businesses and collect it
   - **reminders:** a business could send them to people who aren't customers
2. For each, prepare one short attack story, your proposal, and a cheaper second choice.
3. **Hold the meeting** with Hazem Wael, using the meeting prompt.
4. For each topic, record: proposal, objection, decision, **owner of the decision**, and what is done in the meantime.
5. If a risk is accepted, write a [risk register](../../docs/00-inception/risk-acceptance-policy.md) entry straight away. Who is allowed to approve it?
6. Update your criteria and limits to match what was agreed.
7. Save as `my-work/p1-6-meeting.md`.

## Tips

- Talk about customers and money before you talk about security.
- If Hazem says "do we have evidence?", that's a fair question. "Not yet" is an honest answer. So what would you measure?
- Two of your topics may be rejected. That isn't a failure. **A rejection that nobody writes down is one.**
- Check who approved each risk. It's easy to let the person who wants the feature approve its risk.

## Stuck? Learn it here

- The [product manager's brief](../../docs/personas/product-manager.md): read "How he argues" and "What he'll concede".
- The [risk acceptance policy](../../docs/00-inception/risk-acceptance-policy.md): who may accept what, and for how long.

## Done when

- [ ] Every topic has a decision and an owner.
- [ ] Your criteria and limits match the decisions.
- [ ] Every accepted risk has the right approver and an end date.

## Ask for a review

```text
The guide is learn/p1/task-6-requirements-meeting.md and my file is my-work/p1-6-meeting.md.
You join the team in six months and know nothing. Which decision can't you understand from
my notes? Then check every accepted risk against docs/00-inception/risk-acceptance-policy.md.
Don't open docs/meetings/ or security/risk-register.md.
```

## Model answer

[Our meeting notes](../../docs/meetings/2026-12-15-p1-requirements-review.md). **Then look at entries RA-005 and RA-006 in the [risk register](../../security/risk-register.md).** They show a mistake that we made in this meeting and only noticed in P2.

## You've finished P1

You have stories with a security part, a reviewed API, limits, and decisions with owners. Next, [P2](../p2/README.md) checks if the design can keep those promises.
