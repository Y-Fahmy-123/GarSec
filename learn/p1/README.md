# P1 — Requirements

**Where we are.** P0 decided what matters and what "secure enough" means. Now the product manager has written **34 user stories**: short descriptions of what each kind of user can do. The tech lead has a first draft of the API.

**Your role.** For each story, you ask how it could be misused, and you turn the answer into a requirement that someone can test. You don't write the stories or the API. **You review them and add the security part.**

**Why now.** A missing requirement costs one sentence today. In P5 it's a finding, a fix, another test and an awkward meeting.

## Tasks

| # | Task | You produce |
|---|---|---|
| 1 | [Write abuse cases](task-1-abuse-cases.md) | How each feature could be misused |
| 2 | [Write security criteria](task-2-security-criteria.md) | Rules that a tester can check |
| 3 | [Review the API](task-3-review-the-api.md) | Findings on a real first draft |
| 4 | [Set limits](task-4-set-limits.md) | How much is too much |
| 5 | [Review vendors and personal data](task-5-vendors-and-privacy.md) | What leaves Duebird, and what comes back |
| 6 | [Hold the requirements meeting](task-6-requirements-meeting.md) | Decisions with owners |

**Short on time?** Do tasks 1, 2 and 3 for the payment and refund stories only.

## Before you start

You need the [vision](../../docs/00-inception/vision.md) and the finished P0 documents: [data classification](../../docs/00-inception/data-classification.md), [bug bar](../../docs/00-inception/bug-bar.md) and [Definition of Done](../../docs/00-inception/security-definition-of-done.md). If you did P0, compare your own versions first.

**Which files to avoid.** `docs/01-requirements/`, `api/openapi.yaml` and `docs/meetings/` hold the model answers. Work from the exercise files in this folder: [`stories.md`](stories.md) and [`openapi-draft.yaml`](openapi-draft.yaml).

The finished documents also contain items that were added later, in P2. If the model answer has something you couldn't have known yet, that's why.
