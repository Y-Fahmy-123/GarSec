# Task 8 — Check your work

**Your role.** You ask the fourth question: did we do a good job? In a company, someone who didn't write the model does this. Here, you compare two models made separately: yours and ours.

**Why now.** Every gap found here costs an edit. The same gap found in P5 costs a fix, a retest and an explanation.

## Do it

1. **Check your own model first,** before opening ours:
   - Any blank cells, or abuse cases with no threat?
   - Any criterion that no threat uses? Either it isn't needed, or a threat is missing.
   - Any assumption that nobody has confirmed?
2. **Compare** using the comparison prompt in [working with an AI reviewer](../ai-reviewer.md).
3. Sort the differences:

| Type | Example | What to do |
|---|---|---|
| You missed it | No threat on the job queue | Find out *why*: skipped element, wrong question, unknown technology? |
| We missed it | You found a threat we don't have | Open an issue. You've improved the project |
| Same threat, different severity | High against Medium | Read the bug bar together with your reasoning. One of us is wrong |

4. Write your three most common causes in `my-work/log.md`.

## Tips

- Don't count threats. Forty that fit Duebird beat two hundred that fit anything.
- Ten misses with one cause are one problem, and a fixable one.

## Stuck? Learn it here

- [Shostack's Four Question Frame](https://github.com/adamshostack/4QuestionFrame): what "did we do a good job?" is really asking.
- [OWASP Threat Modeling Project](https://owasp.org/www-project-threat-modeling): more examples and methods.

## Done when

- [ ] You can name your most common cause of missed threats.
- [ ] You know one thing you'll do differently next time.

## You've finished P2

You reviewed a design, tested it, modelled its threats and made decisions. Next, P3 builds the platform and the pipeline, and the pipeline gets its own threat model.
