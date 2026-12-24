# Task 2 — Threat model the pipeline

## Your role

The platform engineer has a [draft design](../../docs/03-platform/platform-design.md). Before anyone builds it, you model it the way you modelled the product in P2 — but the pipeline is its own target, and a worse one: it holds more credentials than the product does, and whoever controls it controls production. It's **crown jewel 4**.

## Why now

The pipeline is cheapest to fix before it's built and before it holds real secrets. Once developers depend on it, every change competes with their work.

## Read first

- The [platform design](../../docs/03-platform/platform-design.md). Read it as an attacker.
- The [data classification](../../docs/00-inception/data-classification.md), for why the pipeline is a crown jewel.
- Your P2 [threat model](../../security/threat-model/README.md), for the STRIDE and attack-tree format. **Stop before** opening `security/threat-model/pipeline/` — that's this task's model answer.

## Do it

1. **List every credential the pipeline can touch,** then, for each, ask *which single job actually needs it*. The gap is where you'll find the most. Save as `my-work/pipeline-credentials.md`.
2. **Draw the data flow:** developer, Gitea, runner, package proxies, registry, the cluster's two namespaces. Mark the trust boundaries. The sharpest one is "code a human reviewed" versus "code that ran".
3. **Run STRIDE** over each element, no blank cells, as in P2.
4. **Then use a checklist:** the [OWASP CI/CD Top 10](https://owasp.org/www-project-top-10-ci-cd-security-risks/). For each of the ten, decide if the draft has it, and link it to your threats. A checklist catches what a blank page misses.
5. **Draw one attack tree:** "run attacker code in production." Find the cheapest path and the cut that closes the most branches.
6. Save as `my-work/pipeline-threats.md`.

## Tips

- **Test, don't guess.** If you can, run Gitea and a runner in Docker, add a marked fake secret, and try to read it from a pull-request job. "The docs say X" is weaker than "I saw X". Never use a real secret.
- **A pull request is untrusted code.** The moment it can run in a job that holds a secret, the secret is the pull request author's.
- **Masking isn't a control.** A runner that hides a secret in its logs doesn't stop a job from sending it somewhere.
- **Look up the versions.** The runner and the forge have had real CVEs this year. Which one does the design pin, and is it patched?
- Don't fix anything yet. The negotiation over what to build is the next task.

## Stuck? Learn it here

- [OWASP Top 10 CI/CD Security Risks](https://owasp.org/www-project-top-10-ci-cd-security-risks/): the checklist for step 4. Read each risk's one-line definition.
- [Poisoned pipeline execution](https://github.com/cider-security-research/top-10-cicd-security-risks/blob/main/docs/CICD-SEC-04-Poisoned-Pipeline-Execution-(PPE).md), OWASP: how a pull request becomes code execution.
- [Dependency confusion](https://medium.com/@alex.birsan/dependency-confusion-3b5ce60f4e4a), Alex Birsan, 2021: the original write-up of risk 3.
- [SLSA](https://slsa.dev/): a framework for artifact integrity — the answer to risk 9.

## Done when

- [ ] Every credential has a "which job needs it" answer.
- [ ] No blank cells in the STRIDE table.
- [ ] All ten OWASP risks are marked present or not, each with a reason.
- [ ] Your attack tree names its cheapest path and its best cut.
- [ ] At least one threat is backed by something you actually ran, not just read.

## Ask for a review

Use the prompt in [working with an AI reviewer](../ai-reviewer.md) with this task part:

```text
Task: I threat modelled the CI/CD pipeline from the platform design. Files:
my-work/pipeline-credentials.md and my-work/pipeline-threats.md.
Check especially:
- Which OWASP CI/CD risk did I miss or wave away?
- Which threat did I only assert, where I could have tested it?
- Is my "cheapest path" really the cheapest, or is there a cheaper one?
Name the gap; don't fill it in for me.
```

## Model answer

The [pipeline threat model](../../security/threat-model/pipeline/README.md), and [attack tree AT-7](../../security/threat-model/attack-trees.md#at-7--run-attacker-code-in-production).
