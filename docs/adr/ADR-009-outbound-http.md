# ADR-009: One safe HTTP client for all outbound requests

| | |
|---|---|
| Status | Accepted |
| Date | 2026-12-17, revised 2026-12-22 |
| Author | Tech lead |
| Reviewers | AppSec ([review](../02-design/architecture-review.md), [meeting](../meetings/2026-12-22-p2-design-review.md)) |

## Context

Duebird makes outbound requests to the payment, tax, and SMS providers and to customer webhook endpoints. Webhook URLs are chosen by customers, so a request can be aimed at Duebird's own internal network unless something stops it.

## Decision

- **One client per language**, used for every outbound request:
    - Node.js (API): a wrapper around `undici` with a custom DNS lookup.
    - Python (worker): a wrapper around `httpcore`, the transport layer of `httpx`. Checking the address that is really connected to needs that layer, and nothing used the rest of `httpx`.
- **Rules enforced inside the client:**
    - HTTPS only.
    - The destination is resolved at connect time and refused unless every resolved address is globally routable. IPv4 written as IPv6 is normalised first. Port 443 only.
    - Redirects are not followed.
    - Connect timeout 3 seconds, total timeout 10 seconds, response size limit 1 MiB.
- **Direct use of `fetch`, `axios`, `requests`, `urllib`, `httpx`, `httpcore`, `undici`, or Node's `http` and `https` modules is banned** by a Semgrep rule in CI.
- Vendor base URLs come from configuration, not from requests. Vendors get their own client instance with named hosts, so the local mocks work. The webhook client accepts no exceptions.

## Alternatives considered

| Option | Why not |
|---|---|
| Validate the URL only when the webhook is registered | DNS can change after validation (rebinding) |
| An egress proxy instead of the client | Useful as a second layer rather than a replacement. A proxy that denies private ranges needs no allowlist; it's built in P3 |

## Consequences

- One place to get outbound safety right in each language.
- A Semgrep rule keeps new code from bypassing it.
- Keycloak and Chromium don't use this client: ADR-005 and ADR-006 cover them.

## Changed after review

- Tighter address, port and library rules (009-F4).
- Separate client for vendors (009-F3).
- Egress proxy planned for P3 (009-F2).
- Keycloak's outbound requests handled in ADR-005 (009-F1).
