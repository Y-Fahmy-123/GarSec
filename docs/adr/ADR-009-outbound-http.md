# ADR-009: One safe HTTP client for all outbound requests

| | |
|---|---|
| Status | Proposed |
| Date | 2026-12-17 |
| Author | Tech lead |
| Reviewers | AppSec |

## Context

Duebird makes outbound requests to the payment, tax, and SMS providers and to customer webhook endpoints. Webhook URLs are chosen by customers, so a request can be aimed at Duebird's own internal network unless something stops it.

## Decision

- **One client per language**, used for every outbound request:
    - Node.js (API): a wrapper around `undici` with a custom DNS lookup.
    - Python (worker): a wrapper around `httpx` with a custom transport.
- **Rules enforced inside the client:**
    - HTTPS only.
    - The destination is resolved at connect time and refused if any resolved address is private, loopback, link-local, or a cloud metadata address.
    - Redirects are not followed.
    - Connect timeout 3 seconds, total timeout 10 seconds, response size limit 1 MiB.
- **Direct use of `fetch`, `axios`, `requests`, or `urllib` is banned** by a Semgrep rule in CI.
- Vendor base URLs come from configuration, not from requests.

## Alternatives considered

| Option | Why not |
|---|---|
| Validate the URL only when the webhook is registered | DNS can change after validation (rebinding) |
| An egress proxy with an allowlist | Stronger, but customer webhook destinations can't be allowlisted in advance |

## Consequences

- One place to get outbound safety right in each language.
- A Semgrep rule keeps new code from bypassing it.
