# Task 2 — Write security criteria

**Your role.** You turn each abuse case into a rule. A developer will build it, and a tester will prove it, so both must understand it the same way.

**Why now.** The rules become part of the story. Then security is included in the work, and isn't an extra list that arrives at the end.

## Read first

Your abuse cases, and the [ASVS worksheet](../p0/asvs-worksheet.csv) or the full [ASVS](https://owasp.org/projects/asvs) for wording.

## Do it

1. For each abuse case from task 1, write one or two criteria.
2. Check each one with three questions:
   - Can a tester answer **yes or no**?
   - Does it say what happens in the **bad** case?
   - Does it leave the *how* to the developer?
3. Add the ASVS number it comes from, if there is one.
4. Look for rules that you've written three times. Move them to a list called **"applies to everything"**.
5. For each abuse case you decide **not** to answer, write that down too, with the reason. In a real team, somebody has to approve it.
6. Save as `my-work/p1-2-criteria.md`.

| Weak | Better |
|---|---|
| Invites must be secure | An invite works once, and stops working after 7 days |
| Protect against brute force | After 10 failed sign-ins, the account is locked for 15 minutes |
| Validate the file | Files that aren't JPEG, PNG or PDF by content are refused |

## Tips

- "Appropriate", "strong", "properly" and "secure" are signs that the rule isn't finished.
- **Numbers make rules testable.** If you don't know the right number, propose one. Someone will correct it.
- Name the refusal. Should a stranger see "forbidden" or "not found"? One of them tells the stranger that the thing exists.
- Pay attention to *when* a check happens. Two requests at the same moment can both pass a check that is made too early.

## Stuck? Learn it here

- [Define security requirements](https://devguide.owasp.org/04-design/02-web-app-checklist/01-define-security-requirements), OWASP Developer Guide: where good requirements come from.
- [Authorization Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/Authorization_Cheat_Sheet.html), OWASP: for every rule about who may do what.

## Done when

- [ ] Each of your abuse cases has a criterion, or a written decision not to have one.
- [ ] None of your criteria uses the word "secure".
- [ ] You have a short list of rules that apply everywhere.

## Ask for a review

```text
The guide is learn/p1/task-2-security-criteria.md and my file is my-work/p1-2-criteria.md.
Be a lazy developer: for each criterion, describe an implementation that follows my words
exactly and is still unsafe. Skip the ones where you can't.
Don't open docs/01-requirements/ or security/.
```

## Model answer

The "Security criteria" parts of [`user-stories.md`](../../docs/01-requirements/user-stories.md), and the cross-cutting table at the top.
