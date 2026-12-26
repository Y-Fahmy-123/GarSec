# CLAUDE.md — how the Duebird team codes

Public coding standards for this repository, for humans and for Claude Code. A
normal engineering team would keep exactly this. It describes how we build; it
says nothing about where any weakness is.

## Stack

- API and web: Node 22, ES modules, Express.
- Workers: Python 3.12, Celery.
- One service per folder under `services/`. CI runs `make <target> SERVICE=<name>`.

## Security rules every feature follows

These are not optional. A pull request that breaks one gets the `security-review`
label and does not merge until it's fixed.

1. **Use the paved roads.** Outbound HTTP goes through the shared safe client
   (built in S1), never a raw `fetch`/`axios`. Database access goes through the
   tenant-scoped repository layer, never a raw query. Authorization goes through
   the middleware, never an inline role check.
2. **Every query is tenant-scoped.** There is no "get by id" that isn't also
   "within this organization". Cross-tenant access is the bug we fear most.
3. **Validate input at the edge** against the OpenAPI contract; reject unknown
   fields rather than ignoring them.
4. **No secrets in code, logs, or images.** Secret scanning blocks commits.
5. **Money and files are special.** Any change to payments, refunds, credit
   notes, or file access needs a test that proves the money or the bytes can't
   move the wrong way.
6. **Fail closed.** If the policy engine, database, or a vendor is unreachable,
   deny, don't allow.

## Tests

- A security unit test accompanies each security requirement from the P2 test
  plan. They live in `services/<svc>/test/security/`.
- `make test` must stay green. "Make the test pass" never means weakening the test.

## Pull requests

- Small, one feature each, from a feature branch into `training`.
- The description says which threat-model items and acceptance criteria it covers.
- CI (build, test, secret scan) must be green to merge.
