# Task 4 — The AppSec review loop

## Your role

A pull request arrives with the `security-review` label. It doesn't merge without your approval. You find what matters, explain it so the developer agrees, and make sure it can't quietly come back.

## Why now

This is the last cheap moment. The author still remembers the code, and no customer uses it yet.

## Read first

- The [bug bar](../../docs/00-inception/bug-bar.md), for ratings.
- The four findings below. They all came up while Duebird was being built. C is a question whose answer was good: that is a result too.

| | What was found | Why it mattered | What was done |
|---|---|---|---|
| **A** | `npm audit` flagged Express 4.21.2. The flaws were in packages it brings: `path-to-regexp`, `qs` and `body-parser` | Denial of service: some crafted requests cost the server far more than they cost the sender | Express 4.22.3, in a change of its own. `git show 618491d` |
| **B** | The API's pod didn't set `automountServiceAccountToken: false`. The datastores' pods did | The API handles requests from anyone. Kubernetes gave it a credential it never uses, ready for whoever breaks in | The token is off. `git show 2d2dfe3` |
| **C** | The threat model asked: is the payment webhook's signature checked over the same bytes the amount is read from? (T-MON-22) | If not, one form of the message is verified and another is believed, and an invoice could be marked paid | Built that way from the start, with a test. [`events.js`](../../app/services/api/src/payments/events.js) |
| **D** | Any payment stopped an invoice from being voided, even a failed one | After a customer's card failed, the business could no longer cancel an invoice sent by mistake | Only received money counts. `git show 1c4e731` |

## Do it

Save everything in `my-work/p4-4-review.md`.

1. **Read each change,** and the files around it.
2. **A: is it reachable?** Read the advisories for [`path-to-regexp`](https://github.com/advisories/GHSA-37ch-88jc-xwx2) and [`qs`](https://github.com/advisories/GHSA-6rw7-vpxm-498p). Does Duebird's code meet their conditions? Would your answer change the decision to upgrade, or only the hurry?
3. **B: keep it fixed.** The IaC scan gives the same report with and without this setting, and no test checks it. Write one in [`deployment.test.js`](../../app/services/api/test/security/deployment.test.js) that covers every pod in both charts. Remove the setting once to see it fail.
4. **C: prove it.** On a throwaway branch, check the signature over `JSON.stringify(JSON.parse(rawBody))` instead. Run `payments.test.js`. Which case notices, and why isn't a changed amount enough to show the problem?
5. **D: find the real mistake.** Read the old criterion in the diff. Did the old code break it?
6. **Write a review comment for each,** as if the pull request were still open: blocking or not, what happens and to whom, the evidence, the smallest fix, and the test that keeps it fixed. For C, write the question you'd ask the author.
7. **Name what caught each one:** scanner, comparison, threat model or a person reading. What would have caught it earlier?

## Tips

- **Read the description first, then the tests, then the code.** The tests show what the author thought about.
- **Compare neighbours.** B wasn't found by knowing everything about Kubernetes. One file was different from the others.
- "This is insecure" starts an argument. "Someone with a pay link can do this, and here's the request" ends one.
- **Too strict is also a finding.** People work around a control that stops honest work.
- Say what you checked and found to be fine. "No comments" could mean you didn't look.
- Keep a dependency upgrade in its own pull request, so it can be reviewed and undone alone.

## Stuck? Learn it here

- [Secure Code Review Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/Secure_Code_Review_Cheat_Sheet.html), OWASP: what to look at, and in which order.
- [How to do a code review](https://google.github.io/eng-practices/review/reviewer/), Google: pace, tone and disagreements.
- [Vulnerable Dependency Management](https://cheatsheetseries.owasp.org/cheatsheets/Vulnerable_Dependency_Management_Cheat_Sheet.html), OWASP: for finding A.
- [Configure service accounts](https://kubernetes.io/docs/tasks/configure-pod-container/configure-service-account/), Kubernetes: what the token in finding B is.

## Done when

- [ ] Each comment names a person who gets hurt, and a way to check the fix.
- [ ] Each has a rating that quotes the bug bar.
- [ ] Your test for B fails without the setting and passes with it.
- [ ] You can say what was wrong in D in one sentence, without blaming the developer.

## Ask for a review

Use the prompt in [working with an AI reviewer](../ai-reviewer.md) with this task part:

```text
The guide is learn/p4/task-4-review-loop.md and my file is my-work/p4-4-review.md.
Play the developer who wrote the code and is in a hurry. For each comment, tell me:
- What would you misunderstand, or argue with?
- Is the evidence enough to act on, or did I only say it's bad practice?
- Is "blocking" fair under docs/00-inception/bug-bar.md?
Then leave the role and name my weakest comment. Don't rewrite it.
```

## Model answer

The team's own words: `git show` for A, B and D gives the reasons in the commit message. For C, see the test "a forged, changed, unsigned or old event is refused" in [`payments.test.js`](../../app/services/api/test/security/payments.test.js). For D, [pull request 27](https://github.com/Y-Fahmy-123/GarSec/pull/27) shows the author pointing at the problem before it was fixed in [28](https://github.com/Y-Fahmy-123/GarSec/pull/28). There's no model test for B: yours may be the first.
