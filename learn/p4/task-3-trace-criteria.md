# Task 3 — Trace criteria to code

## Your role

In P1 the team wrote security criteria, and in P2 it designed for them. Then real code happened. You take a criterion, find the lines that keep it, and say whether the promise still holds.

## Why now

Designs change while they're being built, often for good reasons. If nobody compares, the documents describe one product and the customers use another.

## Read first

- The criteria (`SC-…`) in [`user-stories.md`](../../docs/01-requirements/user-stories.md).
- The [Definition of Done](../../docs/00-inception/security-definition-of-done.md), checks 4 to 7.

**Stop before** `security/test-plan/`. It's this task's model answer.

## Do it

1. **Pick five criteria,** at least one from each row. They were chosen for variety, not because something is wrong with them.

   | Kind | Choose from |
   |---|---|
   | Applies everywhere | SC-X.2, SC-X.3, SC-X.4, SC-X.17 |
   | Money | SC-INV-5.1, SC-PAY-2.1, SC-RFD-1.1 |
   | Outside the API's code | SC-PDF-1.3, SC-WHK-1.1, SC-X.18 |

2. **Split each into its separate claims.** SC-PAY-2.1 makes at least three.
3. **Predict** where each claim is kept: route, repository, migration, worker, chart. Then find the lines. `git grep -n "SC-PAY-2.1" -- app deploy` is a start, not an answer.
4. **Find the test for each claim, and make it fail once.** On a throwaway branch, break the protection, run that test file, and restore the code. For example: `node --test test/security/payments.test.js`.
5. **Give a verdict per claim:** met, partly met, not met, or can't tell from here. "Can't tell" needs the check that would settle it.
6. **Look for drift.** Compare the code with the [ADR](../../docs/adr/) behind one of your criteria. Where they differ, find out whether the change was written down, and whether it's still safe.
7. Save as `my-work/p4-3-trace.md`:

   | Claim | Where it's kept | Test | I broke it by | Verdict |
   |---|---|---|---|---|

## Tips

- **A comment that names a criterion isn't evidence.** It says what the author meant to do.
- **Drift isn't always bad.** The reconciliation role was once going to skip row-level security. The team gave it a narrow read policy instead, which is stronger, and updated the [architecture](../../docs/02-design/architecture.md).
- SC-X.2 names a "policy engine". Find out what plays that part today.
- Check every way in. The API and the worker may both do the thing your criterion is about.
- Some criteria are openly not met. Find one in `user-stories.md`, and follow it to the risk that covers it.
- If the test fails for a different reason than the one you caused, you haven't tested the claim yet.

## Stuck? Learn it here

- [ASVS 5.0](https://github.com/OWASP/ASVS/tree/v5.0.0), OWASP: look up the number after your criterion to see the full requirement.
- [Web Security Testing Guide](https://owasp.org/projects/web-security-testing-guide), OWASP: when you don't know how a claim could be tested.
- [A10:2025 Mishandling of Exceptional Conditions](https://top10.owasp.org/2025/A10_2025-Mishandling_of_Exceptional_Conditions/), OWASP Top 10: for the criteria about what happens when something fails.
- [Business logic testing](https://owasp.org/www-project-web-security-testing-guide/stable/4-Web_Application_Security_Testing/10-Business_Logic_Testing/), OWASP: for the money row.

## Done when

- [ ] Every claim has a file and a line, or an honest "can't tell".
- [ ] You saw at least three tests fail because of a change you made.
- [ ] You found one place where the code and a design document differ, and said which is right.
- [ ] Your throwaway changes are gone.

## Ask for a review

Use the prompt in [working with an AI reviewer](../ai-reviewer.md) with this task part:

```text
The guide is learn/p4/task-3-trace-criteria.md and my file is my-work/p4-3-trace.md.
Open every file and line I cite. Check especially:
- Which line doesn't prove the claim I attached to it?
- Which claim did I miss when I split a criterion?
- Which "met" could be true in the API and false in the worker, or the other way round?
Ask questions; don't give me the verdicts. Don't open security/test-plan/.
```

## Model answer

The [test cases](../../security/test-plan/test-cases.md): each `TC-` has the number of its criterion, and its "Prove it" column names a change that must break the test. The tests are in [`app/services/api/test/security/`](../../app/services/api/test/security/) and [`app/services/worker/test/`](../../app/services/worker/test/). There's no written verdict to compare with, so your evidence has to stand on its own.
