# Threat model — Duebird v1.0

| | |
|---|---|
| Version | 1.1 (T-MON-29 added while writing the test plan) |
| Date | 2026-12-23 |
| Author | AppSec |
| Status | Complete for v1.0 design. Independent review still open |
| Method | STRIDE per element, then per interaction where a flow crosses a trust boundary; attack trees for the crown jewels |

> **Learning with this?** These are model answers. You'll gain far more by doing the [exercises](../../learn/p2/README.md) first and comparing afterwards.

| File | Answers |
|---|---|
| [`0-level-0.md`](0-level-0.md) | **What are we working on?** The whole system, trust boundaries, assumptions |
| [`1-tenant-data.md`](1-tenant-data.md) | **What can go wrong?** Between organizations |
| [`2-money.md`](2-money.md) | … with payments, refunds and credit |
| [`3-staff.md`](3-staff.md) | … with support tools |
| [`4-identity.md`](4-identity.md) | … when signing in |
| [`5-worker-queue.md`](5-worker-queue.md) | … in background jobs |
| [`attack-trees.md`](attack-trees.md) | … when small problems are combined |
| [`ranking-and-decisions.md`](ranking-and-decisions.md) | **What are we doing about it, and did we do a good job?** |
| [Security test plan](../test-plan/README.md) | How we'll prove that each requirement holds |
| [`threats.csv`](threats.csv) | All 149 threats, for sorting and tracking |

## Threat IDs

`T-MON-09` is threat 9 in the money diagram. IDs are never reused. Pull requests, tests and findings refer to them. Areas: `TEN` tenant data, `MON` money, `STF` staff, `IDN` identity, `WRK` worker and queue.

## When to update it

- A pull request adds a component, a data flow, an outside service or a new kind of data.
- An assumption in [level 0](0-level-0.md) stops being true.
- A finding or an incident isn't in the list. Add it, then ask why the model missed it.
- At the latest, before every release.
