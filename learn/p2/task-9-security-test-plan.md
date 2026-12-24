# Task 9 — Write the security test plan

**Your role.** You turn "Duebird must not allow this" into "here is how we'll know". Developers and testers will build from your plan, so it has to be clear without you in the room.

**Why now.** If a requirement can't be tested, it's cheaper to learn that before the code exists. Writing the plan is also the last review of your own requirements.

## Read first

The [security criteria](../../docs/01-requirements/user-stories.md), the [Definition of Done](../../docs/00-inception/security-definition-of-done.md), the [API contract](../../api/openapi.yaml), and your own threat list and ranking.

## Do it

1. Pick **ten criteria**, starting with the most severe. Include at least one about money, one about two organizations, one about background jobs and one about sign-in.
2. For each, write four things:
   - **Do:** the exact action, including the unusual versions of it.
   - **Passes when:** what you see, *and* what must not have changed.
   - **Prove it:** a change to the code that must make this test fail.
   - **Level:** where it runs. Use the cheapest place that can really show the problem.
3. **Build a small authorization matrix.** Take five operations and list every kind of caller you can think of, not only the three roles. Fill in the expected answer from the contract.
4. Decide what stops a pull request, what stops a release, and what only raises an alert.
5. List what machines **can't** test here, and plan one hands-on session for it.
6. Write down every requirement you couldn't turn into a clear yes or no. Those are findings.
7. Save as `my-work/test-plan.md`.

## Tips

- **Test the refusal and the silence.** After "404", check the database. A refused request that still changed something is worse than one that was allowed.
- "One" and "many" behave differently. So do first, middle and last.
- If the rule contains a number, test just below it, exactly on it, and just above it.
- If money or limits are involved, send twenty requests at the same moment.
- A test that takes its expected answer from the code will agree with the bug.

## Stuck? Learn it here

- [Authorization Testing Automation Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/Authorization_Testing_Automation_Cheat_Sheet), OWASP: how to turn a matrix into tests.
- [Web Security Testing Guide](https://owasp.org/www-project-web-security-testing-guide/stable/), OWASP: look up a topic when you don't know *how* to test it. Don't read it from start to end.
- [Business logic testing](https://owasp.org/www-project-web-security-testing-guide/stable/4-Web_Application_Security_Testing/10-Business_Logic_Testing/), OWASP: for the money tests.
- [Schemathesis](https://schemathesis.readthedocs.io/en/stable/): what a tool can test from the API contract alone, and what it can't.

## Done when

- [ ] Someone else could run each test from your words only.
- [ ] Every test has a change that breaks it.
- [ ] Your matrix has at least eight kinds of caller.
- [ ] You found at least one requirement that needs rewriting.

## Ask for a review

```text
The file is my-work/test-plan.md. For each test, describe a broken version of Duebird that
would still pass it. Then tell me which kinds of caller are missing from my matrix, as
questions and not as answers. Don't open security/test-plan/.
```

## Model answer

[`security/test-plan/`](../../security/test-plan/README.md). Compare the callers first; that's where most people miss something.

## You've finished P2

You reviewed a design, tested it, modelled its threats, made decisions, and planned how to prove them. Next, P3 builds the platform and the pipeline, and the pipeline gets its own threat model.
