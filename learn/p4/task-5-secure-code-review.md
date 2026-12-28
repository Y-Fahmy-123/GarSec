# Task 5 — Secure code review (capstone)

## Your role

You've joined the team as the Application Security engineer. Duebird is built and running, but a review
of the last few months of changes turned up a worry: a number of small, plausible-looking commits may
have quietly weakened the controls the earlier phases designed. Your job is to read the code of the
**vulnerable (`training`) edition** and find them — the way you'd audit any real codebase you didn't
write.

## Why this is the capstone

Tasks 1–4 gave you the parts: the paved roads (task 1), the supply chain (task 2), tracing a security
criterion into code (task 3), and the review loop (task 4). This task puts them together on a whole
system. Everything you learned to *build* securely, you now have to *verify* — against code that looks
fine until you ask the right question.

## The brief

There are around **20 deliberate vulnerabilities** planted across `training`. Each one:

- is a believable regression — a refactor, a "convenience", a "perf" or "resilience" tweak — usually with
  a reasonable-sounding comment;
- is never labelled as a bug;
- comes with a test that still passes (the case that would have caught it was quietly removed or was
  never there).

They span the whole range: broken access control, authentication, SSRF, injection, business logic,
cryptography, excessive data exposure, supply chain / CI, logging, and resource limits. Some are a single
changed character; one is a config file, not code.

## How to work it

Use more than one lens — real reviews do:

1. **Threat-model-driven.** Start from what the system must protect (`docs/threat-model/`, the abuse
   cases `AB-*`, the risk register) and go looking in the code for each control. Is it there? Does it do
   what the criterion (`SC-*`) says?
2. **Diff-driven.** Review the recent history. `git log --oneline` and read the changes the way you would
   a pull request — especially where a comment explains *why* a check was loosened.
3. **Tool-assisted.** Run what the pipeline runs: `npm audit` / the SCA scanner, the SAST rules, the IaC
   checks. Some bugs are a tool away. Most are not — tools are a floor, not the review.
4. **Read-the-tests.** A test that asserts *almost* the right thing is a tell. Ask what case it doesn't
   cover.

For each finding, write it up the way task 4 did: **where it is, what the deviation is, how it's abused,
the impact, and the fix.** Rate it with the [bug bar](../../docs/00-inception/bug-bar.md). Then hand your
write-up to your AI colleague as a reviewer — ask it to challenge each finding (is it really exploitable?
what's the precondition?) and to tell you which categories you haven't produced a finding for yet.

## Tips & resources

- The [OWASP Top 10 for Web (2025)](https://owasp.org/www-project-top-ten/) and the
  [OWASP API Security Top 10 (2023)](https://owasp.org/API-Security/editions/2023/en/0x00-header/) are
  your coverage checklist — try to land at least one finding in most categories.
- [OWASP ASVS](https://owasp.org/www-project-application-security-verification-standard/) is good for
  turning "is this secure?" into specific, checkable requirements.
- For a category you're unsure how to review, read its OWASP Cheat Sheet
  ([index](https://cheatsheetseries.owasp.org/)) first, then come back to the code.
- Watch for the subtle shapes: a strict comparison turned loose (`=== true` → truthy), an allow-list with
  one entry removed, a validation clause dropped from a compound condition, an audit call that's simply
  gone, a limit raised or removed, a dependency pinned backwards.

## Checking your work

Hunt first, then check — in this order, so you don't spoil it:

1. Your own write-up, reviewed by your AI colleague.
2. `git diff main training` — the difference between the secure and vulnerable editions **is** the full
   set of planted changes. Use it to see what you missed.
3. The **model answer**, on the secure (`main`) edition at
   [`learn/p4/code-review-model-answer.md`](https://github.com/Y-Fahmy-123/GarSec/blob/main/learn/p4/code-review-model-answer.md) —
   every bug with its exploit, fix, and the reasoning that catches it, plus a difficulty rating. It lives
   on `main` on purpose, so hunting on `training` never shows it to you.

Score yourself honestly: how many did you find unaided, how many needed the diff, how many only made sense
once you read the model answer? The very hard ones fool experienced reviewers — finding even a couple of
those unaided is a strong result.

## Next

In **P5 (testing)** you'll meet these same weaknesses from the outside — discovered by testing a running
Duebird with a proxy and a scanner, rather than by reading the source. Finding a bug both ways, and seeing
why each method catches what it does, is the point.
