# Task 6 — Draw attack trees

**Your role.** You switch sides. STRIDE asked what could happen to each part. Now you want something, and you look for the cheapest way to get it.

**Why now.** You know the single threats. Real attacks combine two or three that looked harmless.

## Read first

The five [crown jewels](../../docs/00-inception/data-classification.md), [sensitive flows](../../docs/01-requirements/sensitive-flows.md), and your own threat list.

## Do it

1. Pick a goal and write it as the attacker would: **"get a refund that isn't owed."**
2. Ask "how?" and write each way as a branch. Between branches it's **OR**. If several steps are all needed, join them with **AND**.
3. Keep asking "how?" until a step is something a person could simply do.
4. Mark each last step with its cost (low, medium, high) and what stops it today, if anything.
5. Find the **cheapest open path**, and the **one control that cuts the most paths**.
6. Repeat for: an invoice marked paid without payment, farming referral credit, reading another organization's data, acting as a staff member, and hiding who did it.
7. Save as `my-work/attack-trees.md`.

## Tips

- The goal is what the attacker *gains*. "Run SQL injection" is a step, not a goal.
- **Include attackers who are allowed to be there:** the dishonest accountant, the curious support agent, the customer who runs their own sign-in server.
- For each rule that protects money, ask which *other* rule it doesn't know about.
- If every path starts with "hack the server", you're thinking about computers and not about the business.

## Stuck? Learn it here

- [Attack Trees](https://www.schneier.com/academic/archives/1999/12/attack_trees.html), Bruce Schneier, 1999: the original article, still the clearest. It covers AND, OR and cost.
- [Business logic vulnerabilities](https://portswigger.net/web-security/logic-flaws), PortSwigger: teaches the way of thinking that money trees need.

## Done when

- [ ] Each tree has at least one path that uses only allowed actions, or you've explained why there can't be one.
- [ ] Each tree names its cheapest path and its best cut.
- [ ] You found at least one attack that your STRIDE list didn't have.

## Ask for a review

```text
The file is my-work/attack-trees.md. Act as the attacker. For each tree, tell me whether
you would really take the path I called cheapest. If you know a cheaper one, tell me only
which branch it belongs to, and let me find it.
```

## Model answer

[`attack-trees.md`](../../security/threat-model/attack-trees.md)
