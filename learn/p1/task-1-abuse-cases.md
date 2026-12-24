# Task 1 — Write abuse cases

**Your role.** A user story says what a person wants to do. An abuse case says what someone could do **with the same feature** that nobody wants.

**Why now.** It's the first moment when features are described clearly enough to misuse, and nobody has built anything yet.

## Read first

[`stories.md`](stories.md), and your worst cases from P0.

## Do it

1. Read all 34 stories once, quickly.
2. Mark each one **security impact: yes or no**, with a short reason. It's "yes" if the story touches data access, sign-in, permissions, money, files, requests to other systems, or secrets.
3. Choose **eight stories**. Include ORG-3, SSO-1, INV-4, PAY-2, RFD-1 and WHK-1, plus two of your own choice.
4. For each, write two or three abuse cases in one sentence: **who, does what, and what they gain.**
   > *A removed member keeps using a browser tab that is still open.*
5. For each feature, use these four attackers in turn:
   - someone **without an account**
   - a member with **too few rights**
   - a member of **another business**
   - someone who has **every right** to use the feature
6. Save as `my-work/p1-1-abuse-cases.md`.

## Tips

- **The fourth attacker is the one people forget.** An accountant who may refund can still refund a friend.
- "An attacker hacks the invoice page" says nothing. Say what they do and what they get.
- Read each acceptance criterion and turn it around. "Only owners can change roles." What if someone who isn't an owner tries?
- Look at the end of things: removed members, cancelled invoices, expired links, closed accounts.
- Almost every story in this product has a security impact. Is that a problem with the question, or a fact about Duebird?

## Stuck? Learn it here

- [Threat Modeling Guide for Software Teams](https://www.martinfowler.com/articles/agile-threat-modelling.html), on Martin Fowler's site: small, regular questions about one feature at a time.
- [Business logic vulnerabilities](https://portswigger.net/web-security/logic-flaws), PortSwigger: free labs where nothing is technically broken. Do one before RFD-1.
- [Abuse Case Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/Abuse_Case_Cheat_Sheet.html), OWASP: good examples, but **OWASP has archived it**, because reviewers said that few teams use the full method. That's why we use one sentence for each case and no big tables.

## Done when

- [ ] Every story has yes or no, with a reason.
- [ ] Each of your eight stories has an abuse case by someone with a normal account.
- [ ] At least two abuse cases use only allowed actions.

## Ask for a review

```text
The guide is learn/p1/task-1-abuse-cases.md and my file is my-work/p1-1-abuse-cases.md.
Compare it only with learn/p1/stories.md. For each of my eight stories, tell me which of the
four attackers I used least. Point out abuse cases that say nothing about what is gained.
Don't open docs/01-requirements/.
```

## Model answer

The "Abuse cases" parts of [`user-stories.md`](../../docs/01-requirements/user-stories.md). Don't read the "Security criteria" yet: they're task 2.
