# ADR-006: Headless Chromium in the worker for PDFs

| | |
|---|---|
| Status | Proposed |
| Date | 2026-12-17 |
| Author | Tech lead |
| Reviewers | AppSec |

## Context

Invoices need to look exactly like the web preview, with the organization's logo, line items, and tax from the tax provider. HTML-to-PDF libraries without a real browser engine render modern CSS poorly.

## Decision

- **Playwright with headless Chromium**, inside the worker container, renders invoice HTML to PDF.
- **Templates** are Jinja2 with autoescaping on.
- **Tax** is fetched from the tax provider through the safe HTTP client (ADR-009) before rendering, and the response fields are passed into the template.
- **JavaScript is disabled** in the rendering page.
- **Assets** (logo, fonts) are loaded from MinIO by URL.
- One Chromium instance per worker process, reused across jobs and restarted every 100 renders.

## Alternatives considered

| Option | Why not |
|---|---|
| WeasyPrint | No browser engine to attack, but weaker CSS support |
| A separate rendering service | Better isolation, but another container to build and run on a 16 GB laptop |
| Rendering in the API | Blocks API requests; Node would need its own Chromium |

## Consequences

- PDFs match the web preview.
- Chromium adds about 300 MB to the worker image.
- Rendering shares the worker container, its network, and its credentials.
