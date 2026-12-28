# infra

Duebird's local Kubernetes cluster and its security baseline, built to [platform design 1.0](../docs/03-platform/platform-design.md) and [ADR-010](../docs/adr/ADR-010-kubernetes.md). One kind cluster, two namespaces — `duebird-staging` and `duebird-prod`.

## Set it up (PowerShell, from this folder)

```powershell
.\setup.ps1              # kindnet (default)
# if the policy gate fails:
.\setup.ps1 -Calico     # disable kindnet, install Calico, retry
```

`setup` creates the cluster, applies the namespaces, network policies and RBAC, then **proves the network policies enforce** and stops if they don't.

| File | What |
|---|---|
| `kind/cluster.yaml` | The cluster, default CNI (kindnet) |
| `kind/cluster-calico.yaml` | Same cluster with the default CNI off, for Calico |
| `kind/registry.sh` | A registry on this machine that the cluster can pull from, to [try the charts](../deploy/README.md#try-it-on-this-machine) without the forge |
| `namespaces.yaml` | `duebird-staging`, `duebird-prod` |
| `policies/` | Per namespace: deny-all, then allow DNS, same-namespace traffic, and public HTTPS for the API, the workers and Keycloak. The renderer and the mock SMS provider answer `worker-general` only, and reach nothing |
| `rbac/` | A `deployer` service account per namespace, scoped to that namespace |
| `secrets/` | How the signing key and other secrets are created, from your environment |
| `policy-check/check.sh` | The ADR-010 gate (below) |

## The two walls

**Between namespaces (network).** `policies/` denies everything, then allows DNS and same-namespace traffic. Keycloak and the API may also reach public addresses over HTTPS, for Google, GitHub and organizations' identity providers. Nothing permits `staging ↔ prod`, so it's denied. This is the compensating control for [RA-011](../security/risk-register.md) (staging and prod share one cluster).

A NetworkPolicy only does something if the CNI enforces it — kindnet's support depends on its version and your kernel, and an unenforced policy is a silent no-op. So setup doesn't trust it. `policy-check/check.sh` runs two probes:

- **control:** a same-namespace connection that **must succeed**;
- **gate:** a cross-namespace connection that **must be blocked**.

If the gate connection gets through, setup **stops** and tells you to switch to Calico. A broken cluster can't pass by blocking everything, because the control would fail too.

**Who can deploy (RBAC).** Each namespace's `deployer` can manage workloads in its **own** namespace and nowhere else — no cluster-admin, no other namespace. It can **create** secrets (CI writes them) but not **read** them back, so a leaked deploy credential can't dump existing secrets.

## Secrets

The signing key and other secrets are Kubernetes Secrets created from your environment at setup — never from a file here. See [`secrets/`](secrets/README.md), which is also honest about what a single-machine secret store does and doesn't protect (T-IDN-18).

## Verified (2026-12-26)

Tested in a real kind cluster in the build sandbox:

| Claim | Result |
|---|---|
| Namespaces, policies and RBAC all apply cleanly | Confirmed |
| `deployer` can deploy in its namespace, **not** in the other | Confirmed (API-server enforced) |
| `deployer` can **create** but **not read** secrets, and has **no** cluster-admin | Confirmed |
| The ADR-010 gate catches a non-enforcing cluster | Confirmed — in the sandbox (kindnet, stripped kernel) the gate's cross-namespace probe got through, so the check **failed and stopped setup**, as designed |
| NetworkPolicy actually enforces | **Not provable here** — the sandbox kernel can't enforce (same limit found in the P2 threat model). On your machine the gate is the source of truth: green means it enforces; red means run `-Calico` |
| Calico path | **Not run here** (needs image pulls the sandbox blocks). The config is ready; validate it on your machine if the gate sends you there |
