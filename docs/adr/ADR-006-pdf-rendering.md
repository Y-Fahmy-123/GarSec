# ADR-006: Headless Chromium in its own container for PDFs

| | |
|---|---|
| Status | Accepted after [spike 3](../02-design/spike-results/spike-3.md) |
| Date | 2026-12-17, revised 2026-12-22 and 2026-12-23 |
| Author | Tech lead |
| Reviewers | AppSec ([review](../02-design/architecture-review.md), [meeting](../meetings/2026-12-22-p2-design-review.md)) |

## Context

Invoices need to look exactly like the web preview, with the organization's logo, line items, and tax from the tax provider. HTML-to-PDF libraries without a real browser engine render modern CSS poorly.

## Decision

- **Playwright with headless Chromium, in its own `renderer` container,** turns invoice HTML into a PDF. The worker sends HTML and gets bytes back.
- **The renderer holds nothing worth stealing:** no secrets, no database or Redis access, no outbound network, non-root, read-only filesystem, and Chromium's sandbox switched on (Playwright leaves it off by default). The sandbox needs three system calls that Docker's default seccomp profile blocks (`clone`, `unshare`, `chroot`); they're allowed for this container only. JavaScript is off.
- **Templates** are Jinja2 with autoescaping on.
- **Tax** is fetched from the tax provider through the safe HTTP client (ADR-009) before rendering, validated against the schema in `vendor-reviews.md`, and only then passed into the template. An invalid response holds the invoice in draft.
- **Jinja2's `safe` filter is banned** by a CI rule.
- **JavaScript is disabled** in the rendering page.
- **Assets** (logo, fonts) are embedded in the HTML as data URIs, and every request the page makes is aborted.
- One Chromium instance, with a new browser context per document and a 15-second limit per render.

## Alternatives considered

| Option | Why not |
|---|---|
| WeasyPrint | No browser engine to attack, but weaker CSS support |
| Rendering inside the worker | A browser bug would run next to the database password and vendor keys |
| Rendering in the API | Blocks API requests; Node would need its own Chromium |

## Consequences

- PDFs match the web preview.
- One more container. Chromium's memory moves there from the worker rather than adding to it.
- A compromised renderer reaches one document at a time and nothing else.

## Changed after review

- Chromium moved to its own container (006-F1).
- No network requests from the page (006-F2).
- Tax data validated (006-F3); fresh context and time limit per render (006-F4).

**After the spike and threat model (2026-12-23)**

- Custom seccomp profile for this container (spike 3).

**When it was built (sprint 4, 2026-12-27)**

- **The seccomp profile is generated, and flat.** Docker's own file allows calls such as `mount` and `bpf` only together with a capability. A Kubernetes node ignores those conditions, so the spike's file would have allowed them all there. [`make.py`](../../app/services/renderer/seccomp/make.py) works the conditions out first.
- **The network wall is two walls.** In Compose the renderer has a network with nobody on it but `worker-general`. In the cluster the namespace's general rules leave it out, because policies add up, and one of its own lets the worker in.
- **Only issued invoices have a PDF,** made when someone first asks. A draft has no tax yet. What an issued invoice says never changes, and the database refuses to change its amounts, so one PDF is enough.
- **The PDF names the customer and their tax ID only.** Their address would outlive a deleted customer (SC-CUS-1.2).
- **Tax is asked for when the invoice is sent,** and the worker holds the invoice after three failed tries.
