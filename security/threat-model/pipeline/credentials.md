# Pipeline credentials

> **Model answer.** Doing the exercises? List them yourself first: [P3 task 2](../../../learn/p3/task-2-threat-model-the-pipeline.md).

The platform engineer's tip, from the plan, is the right place to start: **list every credential the pipeline can touch, then ask which job actually needs each one.** The gap between the two columns is most of this threat model.

## The list

| Credential | What it unlocks | Where the draft keeps it | Which job needs it |
|---|---|---|---|
| **Registry token** (`ci-bot`) | Push and pull every image and package; `ci-bot` is a **site admin**, so in practice: anything | Org-level CI secret, readable by **every job in every repo** | The publish step of a build on `main` or `release/*` |
| **Production kubeconfig** | Deploy anything to production; read every production secret | Org-level CI secret, readable by every job | The deploy step of a `release/*` build only |
| **Staging kubeconfig** | The same, for staging | Org-level CI secret, readable by every job | The deploy step of a `main` build only |
| **`quality-bot` token** | A **site admin** token, used only to comment on pull requests | The bot's environment file | None of ours. The bot uses it |
| **Runner registration token** | Register a runner, which then receives jobs and their secrets | Compose environment file | None. Used once at setup |
| **Product secrets** (database, Redis, Keycloak, vendor keys, the **signing key**) | Run Duebird; the signing key mints tokens for every tenant (T-IDN-18) | Kubernetes secrets, created from the infra repo's values file | The running product, not the pipeline |

## What the list shows

- **A pull-request job needs none of these.** It lints and tests code that isn't trusted yet. In the draft it can read all of them, because Gitea scopes secrets to the organization or the repository, and has **no per-branch or per-environment scope** (checked: there's no environments API, and an org secret is handed to a job on any branch). This is the root of T-CICD-06.
- **Two accounts are site admins for no reason.** `ci-bot` needs to write to the registry; `quality-bot` needs to comment. Neither needs to administer Gitea. A leak of either is total (T-CICD-04).
- **The production kubeconfig lives next to the staging one,** reachable from a staging build, which is reachable from an ordinary merge. The wall between staging and production (ADR-010) is only as strong as the weakest job that can read its key.
- **The signing key would be written from a file in the infra repository.** A secret's worst enemy is a copy of it in Git history. It needs a real secrets store (T-IDN-18, carried from P2).

The fix most of these point to is the same: **a secret belongs to the one job that uses it, not to the pipeline.** That's [CICD-SEC-6](cicd-top-10.md) and the main argument for step 3.
