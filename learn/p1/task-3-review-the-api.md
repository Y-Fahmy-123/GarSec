# Task 3 — Review the API

**Your role.** The tech lead has written a first draft of the API: which addresses exist, what goes in, and what comes out. You review it before anyone builds it.

**Why now.** On paper, changing an address or a field takes a minute. Once customers use it, the same change breaks their systems.

## Read first

[`openapi-draft.yaml`](openapi-draft.yaml): 15 operations in the OpenAPI format. You don't need to know the format well. `paths` are the addresses, `requestBody` is what the caller sends, `responses` is what comes back, and `$ref` points to a shape defined at the end of the file.

**The draft contains at least 13 design problems.** Some are visible in one line. Others only appear when you compare two places.

## Do it

1. Read the file from start to end once, without taking notes.
2. For each operation ask:
   - **Whose** thing is this, and how would the server know?
   - What can the caller **send** that only the server should decide?
   - What comes **back** that the caller shouldn't see?
   - How **many**, how **big**, how **often**?
   - Does Duebird have to **trust** something from outside here?
3. Then look at the file as a whole. What is missing everywhere?
4. Write each finding as: operation, problem, what an attacker gets, and the change you want.
5. Link each finding to the [OWASP API Security Top 10](https://owasp.org/projects/api-security-project).
6. Save as `my-work/p1-3-api-review.md`. **Bonus:** correct the draft in `my-work/openapi.yaml`.

## Tips

- Compare what `createInvoice` accepts with what `getInvoice` returns.
- Read the descriptions too. Developers will build what they say.
- When something has no security line at all, ask if that's a decision or an accident.
- A contract only describes behaviour. It doesn't enforce it. So each finding also needs a security criterion.

## Stuck? Learn it here

- [OWASP API Security Project](https://owasp.org/projects/api-security-project): read each of the ten risks once. For each, ask where it could be in this file.
- [Authorization Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/Authorization_Cheat_Sheet.html), OWASP: for the "whose thing is this?" question.

## Done when

- [ ] You have at least ten findings, and each says what an attacker gets.
- [ ] At least one finding compares two places in the file.
- [ ] At least one finding is about something that's missing.

## Ask for a review

```text
The guide is learn/p1/task-3-review-the-api.md, the draft is learn/p1/openapi-draft.yaml and
my file is my-work/p1-3-api-review.md. Tell me which findings are wrong or too vague. Then
say which of the OWASP API Top 10 risks I haven't found, but not where they are.
Don't open api/openapi.yaml or docs/01-requirements/.
```

## Model answer

[`api-contract-review.md`](../../docs/01-requirements/api-contract-review.md), and the corrected [`openapi.yaml`](../../api/openapi.yaml). Did you find something that isn't in our list? The draft may well contain more than 13 problems. Please open an issue.
