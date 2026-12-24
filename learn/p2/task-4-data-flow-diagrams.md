# Task 4 — Draw data flow diagrams

**Your role.** You make the picture that everyone will argue about. If the picture is wrong, every threat you find later is wrong too.

**Why now.** The design has just become stable enough to draw, and nothing has been built on it yet.

## Read first

[`architecture.md`](../../docs/02-design/architecture.md) and the [stories](../../docs/01-requirements/user-stories.md).

## Do it

1. **Level 0:** one page with the whole system. "Level" means zoom, like a map: level 0 is everything, level 1 opens up one part. List outside parties, processes, data stores and flows first; draw second.
2. **Label every flow with the data it carries.** "Refund ID" is a label. "HTTPS" isn't.
3. **Draw the trust boundaries.** For each, write one sentence: what changes when data crosses here?
4. **Test it.** Walk three stories through the picture: a payer pays (PAY-1), an accountant refunds (RFD-1), an owner connects their company sign-in (SSO-1). A missing arrow means an incomplete diagram.
5. **Level 1:** zoom into five areas: tenant data, money, staff, identity, worker and queue.
6. **Write your assumptions.** If one is false, which threats would you have missed?
7. Save as `my-work/dfd-0.md` to `dfd-5.md`.

## Tips

- Don't copy the container diagram. It shows what connects to what. Yours shows what *moves*, and where trust changes.
- **One of the most important boundaries isn't a network line.** Ask yourself: which two parties share every component here?
- If a process does two jobs with different levels of trust, split it.
- About 5 to 12 elements per diagram. More than that needs another level.

## Stuck? Learn it here

- [Threat Modeling Security Fundamentals](https://learn.microsoft.com/en-us/training/paths/tm-threat-modeling-fundamentals), Microsoft Learn: a free course on each diagram element and on how deep to go.
- [Threat Modeling Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/Threat_Modeling_Cheat_Sheet.html), OWASP: the short version.
- [The Four Question Framework](https://shostack.org/files/papers/The_Four_Question_Framework.pdf), Adam Shostack: why the first question is "what are we working on?"

## Done when

- [ ] Every flow has a data label and a direction.
- [ ] Every boundary has one sentence, and at least one boundary isn't about networks.
- [ ] Three stories can be followed from start to end.

## Ask for a review

```text
The files are my-work/dfd-0.md to dfd-5.md. Check them against
docs/02-design/architecture.md. Walk stories PAY-1, RFD-1 and SSO-1 through my diagrams and
tell me at which step you got lost. Then ask me about the boundary I explained worst.
```

## Model answer

[Level 0](../../security/threat-model/0-level-0.md). The level-1 diagrams share a page with their threats, so finish task 5 before opening those.
