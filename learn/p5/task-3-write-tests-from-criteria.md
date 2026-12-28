# Task 3 — Write tests from the criteria

## Your role

The test plan from P2 says *what* must hold. Now you make it *run*. You take security criteria — the `SC-*` statements and the `AB-*` abuse cases — and turn five of them into checks that pass on a correct Duebird and fail on a broken one, so the promise can never quietly rot.

## Why now

A criterion with no test is a hope. The code changes, someone removes a guard to fix a bug, and nothing notices. A test is the thing that notices. Writing it is also the last check on the criterion: if you can't make it a clear yes/no, it was never clear enough.

## Read first

- The [security criteria](../../docs/01-requirements/user-stories.md) and the [abuse cases](../../learn/p1/task-1-abuse-cases.md) you wrote in P1.
- [`security/test-plan/test-cases.md`](../../security/test-plan/test-cases.md) and the [authorization matrix](../../security/test-plan/authorization-matrix.csv).
- How Duebird already tests itself: the files in [`app/services/api/test/security/`](../../app/services/api/test/security/) and the end-to-end suites in [`app/services/api/test/e2e/`](../../app/services/api/test/e2e/). The `support/` helpers sign people in and talk to the real stack.

## Do it

Save as `my-work/p5-3-tests.md` (and, if you write runnable ones, in a throwaway test file).

1. **Pick five criteria,** by the P2 rule: at least one about **money**, one about **two tenants**, one about **sign-in**, and one about a **limit** (a number — a page size, a body size, a rate).
2. **For each, write the test as four lines** before you write any code:
   - **Caller:** who sends it — which role, token or cookie, which tenant. Include the caller the criterion is *about* refusing.
   - **Do:** the exact request(s). For a limit, three requests: just under, exactly on, just over.
   - **Passes when:** the status you expect **and** the state that must not have changed.
   - **Breaks when:** the one change to Duebird that must make this test go red. If you can't name it, the test is too weak.
3. **Make at least two of them runnable** against your proxy or as a Node script, using the `test/support` helpers as a model for signing in. Prove each one passes on the clean edition.
4. **Then break it, once.** On a throwaway branch of the training edition, or just by aiming the test at the training stack, confirm the test actually goes red where it should. A test you've never seen fail is not yet a test.
5. **Write down any criterion you couldn't turn into a clean yes/no.** That's a finding about the requirement, and it's worth as much as a bug.

## Tips

- **Test the silence.** After a `403` or `404`, query the table. A request that was "refused" but still wrote a row is the worse bug.
- **Take the expected answer from the contract, not the code.** A test that reads its expectation out of the implementation will happily agree with the implementation's bug.
- **Below, on, above.** If the rule has a number, the interesting cases are `n-1`, `n`, `n+1`. Most removed-cap bugs hide exactly at `n+1`.
- **Many callers, not three.** The authorization matrix has more than owner/accountant/viewer: a token with the wrong scope, a member of the *other* tenant, a staff view, an expired credential. The gaps live in the rows people forget.
- **One assertion per promise.** If a test checks five things and goes red, you won't know which promise broke.

## Stuck? Learn it here

- [Authorization Testing Automation](https://cheatsheetseries.owasp.org/cheatsheets/Authorization_Testing_Automation_Cheat_Sheet), OWASP: turning a matrix into tests.
- [Business Logic Testing](https://owasp.org/www-project-web-security-testing-guide/stable/4-Web_Application_Security_Testing/10-Business_Logic_Testing/), OWASP: for the money and limit criteria.
- [node:test](https://nodejs.org/api/test.html): the runner Duebird's own suites use — look at a file in `test/security/` first.
- [Schemathesis](https://schemathesis.readthedocs.io/en/stable/): what the OpenAPI contract alone lets you generate, and where it stops.

## Done when

- [ ] Five criteria, each as caller / do / passes-when / breaks-when.
- [ ] At least one each about money, two tenants, sign-in and a limit.
- [ ] Two of them run, pass on the clean build, and you've watched them fail on a broken one.
- [ ] You found at least one criterion that needed rewriting.

## Ask for a review

```text
The guide is learn/p5/task-3-write-tests-from-criteria.md and my file is my-work/p5-3-tests.md.
For each test, describe a broken Duebird that would still PASS it — then I'll tighten it.
Point out which kinds of caller from the authorization matrix I left out, as questions.
Don't open security/test-plan/ or write the tests for me.
```

## Model answer

[`security/test-plan/test-cases.md`](../../security/test-plan/test-cases.md) and the security suites in [`app/services/api/test/security/`](../../app/services/api/test/security/) are the team's own versions — compare the *callers* first, as in P2. Note how often a real test checks the database after a refusal, not just the status code.
