# P2 — Architecture and threat modeling

**Where we are.** P0 decided what matters most. P1 decided what Duebird must do, and what it must never allow. Now the tech lead has a design. No code exists yet, so this is the cheapest moment to find a wrong idea.

**Your role.** You're the AppSec engineer. You don't draw the architecture; the tech lead does. You question it, test the risky parts, model what can go wrong, and help the team decide.

## Tasks

| # | Task | You produce |
|---|---|---|
| 2 | [Review the design](task-2-design-review.md) | Findings on eight architecture decisions |
| 3 | [Run a spike](task-3-spikes.md) | Evidence for or against a risky idea |
| 4 | [Draw data flow diagrams](task-4-data-flow-diagrams.md) | A map with trust boundaries |
| 5 | [Find threats with STRIDE](task-5-stride.md) | A coverage table and a threat list |
| 6 | [Draw attack trees](task-6-attack-trees.md) | Every way to reach an attacker's goal |
| 7 | [Rank and decide](task-7-rank-and-decide.md) | Decisions, new requirements, accepted risks |
| 8 | [Check your work](task-8-check-your-work.md) | What you missed, and why |
| 9 | [Write the security test plan](task-9-security-test-plan.md) | How you'll know each requirement holds |

Task 1, drafting the architecture, is the tech lead's. The numbers match the [phase plan](../../docs/02-design/README.md).

**Short on time?** Do tasks 4 and 5 for the **money** diagram only, then task 6 for one tree. That covers the core skill.

## Before you start

Read these, about the length of a long article: [vision](../../docs/00-inception/vision.md), [crown jewels](../../docs/00-inception/data-classification.md), [bug bar](../../docs/00-inception/bug-bar.md), and the [architecture](../../docs/02-design/architecture.md).

The architecture you see is the **final** version, after review and spikes. For task 2, use the first draft: `git checkout ba7e1b2`, then return with `git switch main`.
