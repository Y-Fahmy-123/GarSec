# P3 — Platform and pipeline

Before the first feature, the team needs somewhere to commit, build and deploy. That pipeline can put code into production, so we threat model it like a product.

**Learning with this?** Start with the [P3 exercises](../../learn/p3/README.md).

| # | Step | Who | Status |
|---|---|---|---|
| 1 | [Platform design](platform-design.md) drafted; open choices settled by testing ([ADR-010](../adr/ADR-010-kubernetes.md), [ADR-011](../adr/ADR-011-file-store.md)) | Platform engineer | Draft ready |
| 2 | [Pipeline threat model](../../security/threat-model/pipeline/README.md): diagram, every credential and who needs it, STRIDE, the OWASP CI/CD Top 10, and [attack tree AT-7](../../security/threat-model/attack-trees.md#at-7--run-attacker-code-in-production) | AppSec | Done |
| 3 | [Meeting](../meetings/2026-12-25-p3-risk-negotiation.md): what goes in now, what's accepted as a risk, what waits. [Design 1.0](platform-design.md) | AppSec and platform engineer | Done |
| 4 | Build the platform: [services](../../platform/README.md), [runners](../../platform/README.md), [cluster](../../infra/README.md), [Helm chart](../../deploy/README.md) | Developers (Claude Code) | Done |
| 5 | Code skeleton, and a pipeline that takes a hello-world service to staging | Developers (Claude Code) | Next |
| 6 | Day-one controls: branch protection, required review, secret scanning, code and dependency scanning that only warns | AppSec and platform engineer | |
| 7 | Prove the controls work, review RA-001, close the phase | AppSec | |

**The phase is done when** a commit reaches staging through the pipeline, and the pipeline's threats and accepted risks are recorded.

## Work that earlier phases left for P3

| From | Work | Step |
|---|---|---|
| 009-F2 | Egress proxy for outbound requests | 4 |
| T-IDN-23 | Keycloak's own database and database role | 4 |
| T-IDN-18, DT-09 | Somewhere safe for the signing key and other secrets | 4 — **store built** ([infra/secrets](../../infra/secrets/README.md)); a real secret manager is still a pre-multi-host item |
| T-TEN-27 | Encrypted backups | 4 |
| T-WRK-13, ADR-006 | A small renderer image of our own, with its seccomp profile | 5 |
| Spike 2 | Flower with the Redis access rules, and remote control off | 4 |
| Test plan | Seven configuration tests: TC-X.18, TC-ADM-1.3, TC-ADM-3.1, DT-06, DT-08, DT-09, DT-11 | 7 |
| Attack trees | A tree for crown jewel 4, the pipeline | 2 — **done** ([AT-7](../../security/threat-model/attack-trees.md#at-7--run-attacker-code-in-production)) |
| RA-001 | Decide about encryption between services before **2027-01-14** | 7 |
