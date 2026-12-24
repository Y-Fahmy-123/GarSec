# Duebird — Security Definition of Done

> **Model answer.** Learning with GarSec? [Try it yourself](../../learn/p0/task-6-kickoff.md) first.

| | |
|---|---|
| Version | 1.0 |
| Owner | Youssef Fahmy — tech lead and AppSec engineer |
| Status | Approved at P0 kickoff (2026-12-15) |
| Last updated | 2026-12-15 |

A story isn't done until every check below is true. Each one is yes or no; "security was considered" is not a check.

## Applies to every story

1. **Security impact is classified.** The story is labelled `security-impact` if it touches data access, authentication, authorization, money, files, outbound requests, secrets, or the pipeline. Otherwise it carries a one-line reason why it doesn't.
2. **CI security checks pass.** No new Critical or High findings from SAST, dependency scanning, or secrets scanning, unless a risk acceptance is linked in the pull request.
3. **No secrets in code, config, or logs.** Any new secret lives in the secrets store and is referenced by name.

## Applies to stories labelled `security-impact`

4. **Abuse cases and security acceptance criteria are written** on the story, with the ASVS requirements they come from.
5. **Each security acceptance criterion has an automated test** that passes in CI.
6. **AppSec approved the pull request.** The pull request carries the `security-review` label and an approval from AppSec, not just from another developer.
7. **New or changed endpoints are in the OpenAPI contract** with authentication, allowed roles, and rate-limit class declared, and the authorization test matrix covers them.

## Why these seven

- **Checks 1–3 cost almost nothing,** so every story pays them.
- **Checks 4–7 are where the real security work happens,** so they apply only where it matters. Requiring abuse cases on a button colour change trains people to fill in boilerplate, and then they fill in boilerplate on the refund flow too. That compromise came from the P0 kickoff.
- **Check 6 makes review a gate, not a suggestion.** Without it, high-risk changes merge when AppSec is busy.
