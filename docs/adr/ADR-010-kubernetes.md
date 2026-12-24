# ADR-010: Staging and production run on Kubernetes

| | |
|---|---|
| Status | Proposed, until the pipeline threat model is done |
| Date | 2026-12-24 |
| Author | Platform engineer |
| Reviewers | AppSec (P3 step 2) |

## Context

Our documents disagreed. The vision says Duebird runs on a local Kubernetes cluster. The architecture's environment table said Docker Compose for staging and production. The pipeline's design depends on the answer, so we settle it first.

Everything shares one 16 GB laptop.

## Decision

- **Local development** uses Docker Compose, as before.
- **Staging and production** run in one single-node Kubernetes cluster (kind), in two namespaces: `duebird-staging` and `duebird-prod`. Each has its own database, Redis, Keycloak, file store and secrets.
- **The platform** (Gitea, runner, package proxies) stays in Docker Compose, outside the cluster it deploys to.
- **Network policies** deny everything that isn't in the architecture's container diagram.
- **The cluster must prove its network policies work** each time it's created: one connection that must succeed, and the same connection from a pod that must be refused. If the second one succeeds, setup stops.
- Staging is scaled down to nothing when it isn't used.

## Why the cluster has to prove it

We created a cluster, added a policy that blocks one pod, and tried to connect from that pod. **It got through.** Kubernetes had accepted the policy without any error. The test machine's kernel lacked a feature (`NFT_QUEUE`) that kind's network plugin needs, and the only sign was an error in that plugin's log.

A policy is a request to the network plugin, not a guarantee. The renderer's isolation (ADR-006) and the wall between staging and production both depend on it.

## Alternatives considered

| Option | Why not |
|---|---|
| Docker Compose everywhere | Lightest. But most teams deploy to Kubernetes, and what a cluster trusts is a large part of pipeline security |
| Two clusters | A real wall between staging and production, and what we'd choose in a company. It costs another 580 MB or so before Duebird starts |
| k3d | Similar to kind. Not tested |

## Consequences

- **Staging and production share one kernel and one control plane.** Someone who takes over the cluster from staging has production too. The pipeline threat model must judge this.
- Compose and Helm both describe the product, and can drift apart.
- Kubernetes uses about 580 MB when idle (measured). See the [platform design](../03-platform/platform-design.md) for the full budget.

## Not tested yet

Whether network policies work on Docker Desktop for Windows. The setup check answers that on each machine.
