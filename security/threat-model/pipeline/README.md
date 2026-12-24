# Threat model — the delivery pipeline

| | |
|---|---|
| Version | 1.0 |
| Date | 2026-12-24 |
| Author | AppSec |
| Status | Draft for the P3 step-3 meeting with the platform engineer |
| Method | STRIDE per element, then per interaction; the OWASP CI/CD Top 10 as a checklist; one attack tree |
| Models | [Platform design 0.9](../../../docs/03-platform/platform-design.md) (commit 7b2a815) |

> **Learning with this?** This is a model answer. Do the [P3 exercises](../../../learn/p3/README.md) first.

The pipeline is **crown jewel 4** in the [data classification](../../../docs/00-inception/data-classification.md): *whoever controls the pipeline controls production, and it holds more credentials than the product itself.* So it gets its own threat model, separate from the product's.

The product's threat model asks "can one tenant reach another?". This one asks a different question: **can anything that isn't reviewed, signed code reach production?** Every threat below is a way the answer becomes yes.

| File | Holds |
|---|---|
| [`credentials.md`](credentials.md) | Every credential the pipeline can touch, and which job actually needs it |
| [`threats.md`](threats.md) | The data flow diagram, the STRIDE pass, and the threat list |
| [`cicd-top-10.md`](cicd-top-10.md) | The OWASP CI/CD Top 10 as a checklist, each risk mapped to our threats |
| [Attack tree AT-7](../attack-trees.md) | Every way to run attacker code in production |

## How this was tested

Threats aren't guessed. The [drafted platform](../../../docs/03-platform/platform-design.md) was built on 2026-12-24 with Gitea 28.5.0 and Gitea Runner 6.2.1, loaded with marked fake secrets, and attacked as an ordinary developer. Each threat below says what was observed. Nothing here used a real credential.

## Threat IDs

`T-CICD-NN`. The area code is `CICD`. IDs are never reused. The other areas are in the [product threat model](../README.md).

## What happens next

Step 3 is a meeting with the platform engineer. He'll argue that some of these can wait until after launch. Each one he defers becomes a dated entry in the [risk register](../../risk-register.md). This document is the input to that meeting, not its outcome: the decisions here are **AppSec's recommendation**, not the final call.
