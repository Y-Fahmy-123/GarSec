# P2 — Architecture and threat modeling

The system gets its shape, then AppSec attacks that shape on paper before any code exists.

| # | Step | Who | Status |
|---|---|---|---|
| 1 | Architecture, data model, and ADRs drafted by the tech lead | Tech lead | Done, reviewed |
| 2 | AppSec review of the architecture; design meeting with the tech lead | AppSec | Done |
| 3 | [Spikes](spikes.md) for ADR-002, 004, 005 and 006 | Developers (Claude Code) | Next; spike 2 first |
| 4 | Data flow diagrams: level 0 and five level-1 diagrams (identity, tenant data plane, worker and queue, money, staff) | AppSec | |
| 5 | STRIDE per element with a coverage ledger | AppSec | |
| 6 | Attack trees for money flows and referral abuse | AppSec | |
| 7 | Ranking, decisions, new security requirements, risk register | AppSec, with approvers | |
| 8 | Independent review of the threat model and reconciliation | Reviewer | |
| 9 | Security test plan | AppSec | |

| Document | What it holds |
|---|---|
| [`architecture.md`](architecture.md) | Context and container diagrams, data model, database roles, request path |
| [`../adr/`](../adr/) | Architecture decision records ADR-001 to ADR-009 |
| [`architecture-review.md`](architecture-review.md) | AppSec review of ADR-002 to ADR-009: findings, verdicts, and gaps in our own requirements |
| [Meeting notes](../meetings/2026-12-22-p2-design-review.md) | What was agreed, changed, deferred or accepted as a risk |
| [`spikes.md`](spikes.md) | Four experiments: question, pass criteria, prompt, and result template |
