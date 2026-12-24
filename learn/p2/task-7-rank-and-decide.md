# Task 7 — Rank and decide

**Your role.** You turn a long list into decisions the team can act on. You recommend; the business accepts risk, never you.

**Why now.** A threat list with no decisions is only a list of worries.

## Read first

[Bug bar](../../docs/00-inception/bug-bar.md) and [risk acceptance policy](../../docs/00-inception/risk-acceptance-policy.md).

## Do it

For each threat:

1. **Rate it** with the bug bar, using the realistic worst result if nothing stopped it.
2. **Look for an existing criterion** that covers it. Many will be covered. Write its ID.
3. **Decide:** *eliminate* (remove the feature or flow), *mitigate* (add a control), *transfer* (someone else handles it, as with card data), or *accept*.
4. For an uncovered threat you mitigate, **write a new criterion.** A tester must be able to answer yes or no.
5. For a risk you'd accept, write a register entry with an approver from the policy and an end date.
6. Then choose **the six controls you'd build first.**

Save as `my-work/ranking.md`.

## Tips

- If almost everything is High, you haven't failed. Severity just can't choose for you any more. Ask which control protects the most.
- "Improve logging" can't be tested. "Every refund writes an audit row naming the person" can.
- Look for two requirements that disagree. Bugs live between them.
- Prefer eliminating. A flow that doesn't exist needs no protection.

## Stuck? Learn it here

- [Threat Modeling Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/Threat_Modeling_Cheat_Sheet.html), OWASP: ways to respond to a threat.
- [ASVS baseline](../../docs/00-inception/asvs-baseline.md), in this repository: ready-made, testable wording.
- [Risk register](../../security/risk-register.md): how a finished entry looks. Use RA-001 and RA-002 as examples; the later ones belong to the model answer.

## Done when

- [ ] Every threat has a severity, a decision and an ID or a new criterion.
- [ ] Nothing is accepted by the wrong person or without an end date.
- [ ] You can defend your top six in two minutes.

## Ask for a review

```text
The file is my-work/ranking.md. You are Karim, the tech lead in docs/personas/tech-lead.md.
Argue against my three most expensive decisions using his priorities. Afterwards, leave the
role and tell me which of my answers were weak.
```

## Model answer

[`ranking-and-decisions.md`](../../security/threat-model/ranking-and-decisions.md) and the [risk register](../../security/risk-register.md)
