# Task 3 — Run a spike

**Your role.** Some design ideas can't be settled by reading. A spike is a small throwaway experiment that answers one question. Developers usually run it; you make sure it proves what it claims.

**Why now.** A "no" today changes one document. A "no" during implementation changes the product.

## Read first

[`spikes.md`](../../docs/02-design/spikes.md): the rules, four questions, and the pass criteria.

## Do it

1. Pick one. **Spike 1** (tenant isolation) is the easiest. **Spike 4** (single sign-on) is the hardest and the most surprising.
2. Before running anything, write down **your prediction** and how you'd attack it.
3. Build it, by hand or with an AI coding assistant and the prompt in the file.
4. **Read every test before you believe it.** Then make each control fail on purpose.
5. Fill in the result template as `my-work/spike-<number>.md`.

## Tips

- **A blank result isn't a pass.** While making the model answers, "attack refused" appeared because the service had never started. It looked like success.
- Reset everything between tests. Leftovers from one attack can make the next one look blocked.
- If your result matches your prediction exactly, try one more attack of the same kind.
- Never change a criterion because the test failed. Report it.

## Stuck? Learn it here

- [Row security policies](https://www.postgresql.org/docs/18/ddl-rowsecurity.html), PostgreSQL: spike 1.
- [Using Redis](https://docs.celeryq.dev/en/main/getting-started/backends-and-brokers/redis.html), Celery: spike 2. Read "visibility timeout" twice.
- [Playwright in Docker](https://playwright.dev/python/docs/docker): spike 3. Read the part about untrusted websites.
- [Application initiated actions](https://github.com/keycloak/keycloak-community/blob/main/design/application-initiated-actions.md), Keycloak: spike 4.

## Done when

- [ ] Every control failed, and you saw it fail.
- [ ] Someone else could repeat your run from your notes.
- [ ] You wrote what surprised you. If nothing did, look again.

## Ask for a review

```text
The file is my-work/spike-<number>.md and the code is in spikes/<folder>. For each pass
criterion, tell me one way my test could pass even if the protection were broken.
```

## Model answer

[`spike-results/`](../../docs/02-design/spike-results/). The code is on the branches `spike/1-rls`, `spike/2-queue`, `spike/3-renderer` and `spike/4-sso`.
