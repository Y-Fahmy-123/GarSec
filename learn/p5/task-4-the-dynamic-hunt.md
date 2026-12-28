# Task 4 — The dynamic hunt (capstone)

## Your role

This is the phase's capstone. The training edition is running behind your proxy, you have sessions for several roles and two tenants, and your job is the one an attacker has: find what this running system actually gets wrong. You work from the outside, over HTTP, with no access to the source. Every finding ends as a request someone else can replay.

## Why now

Everything before this was preparation: the proxy, the map of tools, the tests. This is where you use them against a real, imperfect build and see what holds. It's also the honest moment of the phase — some weaknesses you'll confirm cold, some you'll only half-reach, and some you'll decide are invisible from where you stand. Reporting all three truthfully *is* the skill.

## Read first

- Your own task 1 setup and task 3 tests.
- The [security criteria](../../docs/01-requirements/user-stories.md) and [abuse cases](../../learn/p1/task-1-abuse-cases.md) — your hunt list comes from here, not from guesswork.
- The [bug bar](../../docs/00-inception/bug-bar.md), for rating what you find.
- **Not** the [security test report](security-test-report.md). That's the model answer. Hunt first.

## How to hunt — pick the thread, don't spray

A scanner sprays. You think. Each promise in the criteria is a thread to pull. Good threads for a product like Duebird:

1. **Access control, caller by caller.** Take one object and request it as every caller: the right role, the wrong role, a token with the wrong scope, **a member of the other tenant**, no credential. The contract says what each should get. Where reality disagrees, you have a finding. (Pay special attention to the cross-tenant row — it's the one that matters most, and the one that must always be "no.")
2. **State-changing requests and the session.** A cookie-authenticated change should only be honoured when the app itself asked for it. Try the awkward variants: a missing header, a foreign one, an odd content type. Does the server still accept the change?
3. **Numbers and limits.** Every page size, body size and rate is a promise with an edge. Send just over each one. Does a value the contract forbids come back `200`?
4. **Outbound calls you can steer.** Anywhere you hand the server a URL (a webhook, an identity provider, anything it will fetch), aim it inward — loopback, private ranges, the cloud metadata address — and watch whether the server's own guard refuses it. Compare several ranges: a hole is often one specific range accepted while its neighbours are blocked.
5. **Money and multi-step flows.** Take a real invoice all the way — send, pay, refund — and at each state try the action that should now be refused. These bugs never show up in a single request.
6. **What comes back.** Read every response field against the contract. An answer that carries an id, a secret or an internal name it was never meant to is a finding, even with a `200`.

For each thread, **confirm by contrast**: run the same request on the clean edition (`main`) and watch it behave differently. That contrast is your proof it's a real regression and not just how Duebird works.

## Do it

Save as `my-work/p5-4-findings.md`.

1. **Work at least four of the six threads** above. Aim for breadth over depth — you're mapping what's wrong, not writing one perfect exploit.
2. **For every finding, capture a replay.** The exact request (method, path, headers that matter, body) and the exact response (status, the telling part of the body). A finding with no replay isn't one yet.
3. **Confirm against the clean edition.** Note the status there vs. the training edition. If they're the same, it's not a finding — it's the product working as designed.
4. **For each, write:** what you sent, what you expected from the contract, what you got, who it hurts and how, and the `SC-*` / `AB-*` it breaks.
5. **Keep your dead ends.** Where you suspected a weakness but the running system refused you, or where the effect would only show in a downloaded file or an internal log you can't see — write that down too. In task 5 you'll sort your dead ends into "safe" vs. "I just couldn't reach it from here," and they are not the same.
6. **Rate each** against the bug bar, and say why.

## Tips

- **Proof is a replay, not a feeling.** "It let me" → paste the request and the status.
- **Contrast is proof.** The clean edition is your oracle. Training `200`, main `400` on the identical request — now you know.
- **A refused request can still have changed something.** After every "nice try," check the state it could have touched.
- **Don't trust a single `200`.** Confirm the *effect*. A reflected value, a created row, a surviving token — the status is only the start.
- **Stay in scope and stay honest.** If a weakness needs a condition you can't create from the outside (a compromised third party, a misconfigured neighbour, a file you'd have to open in a spreadsheet to see the effect), that's a real limit of DAST — report it as "not reachable from here," not as "safe."
- **Name the gap, not just the bug.** For each finding, note what *would* have caught it earliest: a test, a scanner, a reviewer. That's the P5 lesson in one line.

## Done when

- [ ] You worked at least four threads and have findings with replays for each thread that produced one.
- [ ] Every finding is confirmed by contrast with the clean edition.
- [ ] Each finding names who it hurts, the criterion it breaks, and a bug-bar rating.
- [ ] You kept your dead ends, and can say which are "safe" and which are "couldn't reach."

## Ask for a review

Use the prompt in [working with an AI reviewer](../ai-reviewer.md) with this task part:

```text
The guide is learn/p5/task-4-the-dynamic-hunt.md and my file is my-work/p5-4-findings.md.
For each finding, play a skeptical engineer: is my replay enough to reproduce it from my
words alone, or did I rely on something I didn't write down? Is my clean-edition contrast
actually there? Then ask me which thread I worked least, and what I might have missed in it.
Don't tell me the findings and don't open learn/p5/security-test-report.md.
```

## Model answer

The [security test report](security-test-report.md) — the findings with their evidence — on the **clean edition (`main`) only**. Open it after your own hunt and run the [comparison prompt](../ai-reviewer.md#the-comparison-prompt). Compare three things: which findings you both have, which you reached that it treats as out of DAST's reach (or the reverse), and whether your ratings match. The misses with the same cause are the ones to learn from.
