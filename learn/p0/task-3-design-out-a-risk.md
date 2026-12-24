# Task 3 — Design a risk out

**Your role.** The strongest thing an AppSec engineer can do is remove a risk before it exists. No later control is as good as data you never had.

**Why now.** Payers will pay invoices by card. How that works shapes the whole product, and changing it later is very expensive.

**The situation.** The team sees three ways to take card payments:

1. Duebird has its own card form and passes the numbers on to a payment provider.
2. Duebird's page contains card fields that the provider supplies and controls.
3. The payer goes to a page on the provider's own site, and comes back afterwards.

The vision already names the winner. Your job is to write **why**, and what the choice costs.

## Do it

Write a one-page Architecture Decision Record (ADR), a short note that explains one decision to people who will join later:

1. **Context:** what's the problem, and what limits you? Don't argue yet.
2. **Decision:** what you'll do, step by step, in the present tense.
3. **Alternatives:** the other two options, each with its **best** argument and why it still lost.
4. **Consequences:** the good ones, and at least two **bad** ones.
5. **New risks:** this is the real test. The risk hasn't disappeared, it has *moved*. What does Duebird now have to trust that it didn't before?
6. **Requirements:** turn each new risk into a rule that someone can check.
7. Save as `my-work/p0-3-adr-cards.md`.

## Tips

- If your ADR lists only advantages, it's an advertisement.
- Follow the money after the card is charged. **How does Duebird find out that it was paid? Who else could tell it that?**
- Avoiding a big compliance duty is a perfectly good reason. Say so openly.

## Stuck? Learn it here

- [Architecture Decision Record](https://www.martinfowler.com/bliki/ArchitectureDecisionRecord.html), Martin Fowler: what an ADR is.
- [PCI FAQ 1439](https://www.pcisecuritystandards.org/faqs/1439/) and [FAQ 1293](https://www.pcisecuritystandards.org/faqs/1293/), PCI Security Standards Council: how the card industry's rules treat a redirect, compared with pages that contain your own elements.

## Done when

- [ ] Someone who disagrees would say that you described their option fairly.
- [ ] You named at least two risks that the decision **creates**.
- [ ] Each new risk has a rule that can be tested.

## Ask for a review

```text
The guide is learn/p0/task-3-design-out-a-risk.md and my file is my-work/p0-3-adr-cards.md.
Defend the option I rejected most quickly. Then tell me whether I found where the risk
moved to. If I didn't, ask me one question that leads there.
Don't open docs/adr/.
```

## Model answer

[`ADR-001-no-card-data.md`](../../docs/adr/ADR-001-no-card-data.md). Compare the last section first.
