# P2 — Architecture and threat modeling

The system gets its shape, then AppSec attacks that shape on paper before any code exists.

**Learning with this?** Start with the [P2 exercises](../../learn/p2/README.md). The documents below include model answers.

| # | Step | Who | Status |
|---|---|---|---|
| 1 | Architecture, data model, and ADRs drafted by the tech lead | Tech lead | Done, reviewed |
| 2 | AppSec review of the architecture; design meeting with the tech lead | AppSec | Done |
| 3 | [Spikes](spikes.md) for ADR-002, 004, 005 and 006 | Developers (Claude Code) | Done: [results](spike-results/), [readout](../meetings/2026-12-23-p2-spike-readout.md) |
| 4 | Data flow diagrams: level 0 and five level-1 diagrams (tenant data, money, staff, identity, worker and queue) | AppSec | Done: [level 0](../../security/threat-model/0-level-0.md) |
| 5 | STRIDE per element with a coverage table, then per interaction across trust boundaries | AppSec | Done: [threat model](../../security/threat-model/README.md) |
| 6 | Attack trees for money, referral abuse, and each crown jewel that exists so far | AppSec | Done: [attack trees](../../security/threat-model/attack-trees.md) |
| 7 | Ranking, decisions, new security requirements, risk register | AppSec, with approvers | Done: [ranking](../../security/threat-model/ranking-and-decisions.md) |
| 8 | Independent review of the threat model | Reviewer | Open. Self-checks done; needs someone who didn't write it |
| 9 | Security test plan | AppSec | Done: [test plan](../../security/test-plan/README.md) |

| Document | What it holds |
|---|---|
| [`architecture.md`](architecture.md) | Context and container diagrams, data model, database roles, request path |
| [`../adr/`](../adr/) | Architecture decision records ADR-001 to ADR-009 |
| [`architecture-review.md`](architecture-review.md) | AppSec review of ADR-002 to ADR-009: findings, verdicts, and gaps in our own requirements |
| [Meeting notes](../meetings/2026-12-22-p2-design-review.md) | What was agreed, changed, deferred or accepted as a risk |
| [`spikes.md`](spikes.md) | Four experiments: question, pass criteria, prompt, and result template |
