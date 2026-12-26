# Platform

The internal forge the Duebird team commits, builds and deploys through, built to [platform design 1.0](../docs/03-platform/platform-design.md). This is the **secure edition** on `main`; the deliberately vulnerable edition is on the `training` branch.

Four parts, each a Compose profile or file:

| Part | What | Where |
|---|---|---|
| Forge | Gitea + its database, and Mailpit for its mail | `compose.yaml`, profile `forge` |
| Registries | Verdaccio (npm) and pypiserver, the public-registry stand-ins | `compose.yaml`, profile `registry` |
| Runners | Build and deploy runners (the split from the threat model) | `compose.runners.yaml` |
| Cluster | kind, namespaces, network policies | `../infra/` *(step 4c)* |

## Run it (PowerShell, from this folder)

```powershell
Copy-Item .env.example .env      # then fill in FORGE_DB_PASSWORD once
docker run --rm alpine:3 sh -c "head -c 24 /dev/urandom | base64"   # a value for it

docker compose --profile forge --profile registry up -d
```

- Gitea: <http://localhost:3000>  ·  Mailpit: <http://localhost:8025>  ·  npm: <http://localhost:4873>  ·  PyPI: <http://localhost:8081>
- Everything binds to `127.0.0.1` only. Nothing is reachable from outside the machine.
- First run: create the admin and `ci-bot` / `quality-bot` accounts with the setup steps in step 4b.

Stop and wipe:

```powershell
docker compose --profile forge --profile registry down -v
```

## What the secure edition already enforces here

- **No default passwords.** The forge won't start without `FORGE_DB_PASSWORD` (the `:?` in `compose.yaml`).
- **Empty-by-default accounts** ([RA-009](../security/risk-register.md)): self-registration is on, but a new account can't create an organisation or see any repo until an owner adds it.
- **Our own package names can't be shadowed** (T-CICD-11): the `@duebird/*` scope in `registry/verdaccio.yaml` has no upstream proxy.
- **Every image is pinned by digest,** so a moved tag can't change what runs.

## The runners (4b)

Two runners, because one runner that held every secret and the host Docker socket was the threat model's two worst findings (T-CICD-06, T-CICD-20, both Critical):

- **`runner-build`** runs pull-request and build/test jobs — untrusted code. It holds no deploy keys. Register it with an org/site token (`BUILD_RUNNER_TOKEN`).
- **`runner-deploy`** runs deploy jobs only. It holds the kubeconfigs (added in 4c) and is registered to the **`infra` repo only** (`DEPLOY_RUNNER_TOKEN`), so a pull request in `app` can't make it run anything.

Neither mounts the host Docker socket (T-CICD-07). Each gets its **own Docker daemon as a sidecar**, isolated from the machine — a job that escapes lands in the sidecar, not on the host. The sidecar is privileged (a daemon has to be); set `DIND_IMAGE=docker:27-dind-rootless` to reduce that, once you've confirmed rootless starts on your machine.

Get the two tokens from the forge, put them in `.env`, then:

```powershell
docker compose -f compose.yaml -f compose.runners.yaml --profile forge --profile runners up -d
```

## Verified (2026-12-26, in the build sandbox)

| Claim | Result |
|---|---|
| Config is valid and **refuses to start** without `FORGE_DB_PASSWORD` | Confirmed |
| All five services come up and respond (Gitea, its DB, Verdaccio, pypiserver, Mailpit) | Confirmed |
| **Empty-by-default accounts** (RA-009): a self-registered stranger gets **403** creating an org and **404** on a private repo, and is not an admin | Confirmed |
| Verdaccio serves with our config | Confirmed |
| **`@duebird/*` is never proxied upstream** (T-CICD-11) | Mechanism confirmed by inspection — the scope's package block has no `proxy:` key. The live "ours resolves locally, a public shadow is refused" check needs npmjs reachable, so **run it on your machine** (`npm install @duebird/nope` must fail, not fetch) |
| **No host Docker socket on either runner** (T-CICD-07) | Confirmed — no `docker.sock` mount anywhere; a job container sees no host socket |
| **A job builds against the isolated sidecar daemon over TLS** | Confirmed — once the sidecar hostname was pinned so its cert matched, a client verified and reached the daemon, and a build ran against it |
| **`runner-build` registers with only the `build` label** | Confirmed — `labels: [build], declare success` |
| Rootless sidecar daemon (`docker:27-dind-rootless`) | **Not verified here** — nested rootless networking doesn't work in the build sandbox. The default is the standard daemon, which was tested; validate rootless on your machine before relying on it |

What this folder does **not** yet do — the cluster, deploy-by-digest — comes in 4c–4d.
