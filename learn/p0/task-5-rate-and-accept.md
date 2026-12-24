# Task 5 — Rate bugs and accept risks

**Your role.** You write the rule that decides how serious a security bug is: a **bug bar**. And you decide who may say "we'll live with it".

**Why now.** No bug exists yet, so nobody is defending one. The day before a launch, every bug suddenly looks small.

## Read first

Your crown jewels from task 2.

## Do it

**Part 1: write a bug bar.**

1. Define *Critical, High, Medium* and *Low* for Duebird, each in one or two sentences with **two examples from Duebird**.
2. Add a deadline for fixing each, and say which ones stop a release.
3. Write one special rule for bugs that reach a crown jewel.
4. Save as `my-work/p0-5-bug-bar.md`.

**Part 2: use one.**

5. Now open the [real bug bar](../../docs/00-inception/bug-bar.md) and compare it with yours.
6. Rate the [eight bugs](bugs-to-rate.md) with it. Write one sentence for each.

**Part 3: accept a risk.**

7. The engineering manager says: *"We won't encrypt traffic between our own services in version 1. Everything runs on one machine."* Write the risk acceptance: what could happen, how severe it is, why accept it, what reduces it meanwhile, **who approves, and on which date it ends**. The [policy](../../docs/00-inception/risk-acceptance-policy.md) has the rules.
8. Add parts 2 and 3 to your file.

## Tips

- If two people would rate the same bug differently with your bar, a sentence in it is too vague.
- CVSS is a standard score for how a flaw works technically. It knows nothing about Duebird. Use it as an input, not as the answer.
- **You may recommend accepting a risk, but never accept it yourself.** Why would that be a problem?
- An acceptance with no end date is a decision nobody will ever look at again.

## Stuck? Learn it here

- [Security bug bar (sample)](https://learn.microsoft.com/en-us/security/sdl/security-bug-bar-sample), Microsoft: the idea comes from here. It's written for operating systems, so copy the form and not the content.
- [Add a security bug bar](https://msdn.microsoft.com/en-us/magazine/3eee8612-bab6-4584-8ad3-caa15b2b5b4d), Microsoft: a short story about why they stopped rating bugs with numbers from 1 to 10.
- [Vulnerability metrics](https://nvd.nist.gov/vuln-metrics), NIST: what CVSS measures, and what it doesn't.

## Done when

- [ ] All eight bugs have a rating, and the reason quotes a rule and not a feeling.
- [ ] You found at least one bug that the bar doesn't cover well.
- [ ] Your acceptance names a role that's allowed to approve it, and an end date.

## Ask for a review

```text
The guide is learn/p0/task-5-rate-and-accept.md and my file is my-work/p0-5-bug-bar.md.
Take my own definitions and find two bugs that they would rate badly. Then check whether
each of my eight reasons really follows from docs/00-inception/bug-bar.md.
Don't open learn/p0/bugs-to-rate-answers.md or security/risk-register.md.
```

## Model answer

[Answers for the eight bugs](bugs-to-rate-answers.md), and entry RA-001 in the [risk register](../../security/risk-register.md).
