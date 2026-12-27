> **These workflows now live in [`.gitea/workflows/`](../../.gitea/workflows/)** so the
> Gitea forge actually runs them (Gitea only loads workflows from that folder).
> Each runs the scanner by **copying the checkout into the tool container**, not
> bind-mounting it — the build runner's Docker is an isolated sidecar daemon, so a
> `-v $PWD` mount would see nothing. `secret-scan` blocks; the rest warn only.

# Day-one controls

Scanning that's on from the first commit, so the habit forms before there's much code. Reusable workflows the Duebird repos include. SHA-pinned actions, read-only token, no secrets.

| Control | Mode | What |
|---|---|---|
| `secret-scan.yaml` | **Blocking** | gitleaks fails the build if a secret is committed. Config and allowlist in [`../../.gitleaks.toml`](../../.gitleaks.toml) |
| `sast.yaml` | Warn-only | Semgrep comments; it doesn't block yet |
| `deps.yaml` | Warn-only | Trivy reports vulnerable dependencies, and fixable High and Critical flaws in each image that CI publishes; it doesn't block yet |
| `paved-road.yaml` | Warn-only | Our own Semgrep rules for `app/CLAUDE.md`. Rules in [`../../security/semgrep/`](../../security/semgrep/README.md) |
| `iac.yaml` | Warn-only | Trivy checks the Helm chart in `deploy/` and the manifests in `infra/` |

**Why one blocks and the rest warn.** A secret in Git is already a breach — there's nothing to tune, so it blocks from day one. SAST and dependency scanners are noisy on a new codebase; they run in warn-only mode until the team has triaged the first wave, then the decision to flip them to blocking is made with real data (step 6).

Secret scanning also runs **before** a commit, via [`../../.pre-commit-config.yaml`](../../.pre-commit-config.yaml) — install once with `pip install pre-commit && pre-commit install`. The CI copy is the backstop for anyone who skips the hook.

## What each layer catches

| Layer | Catches | Example | Doesn't catch |
|---|---|---|---|
| Secret scan | Credentials in Git | A token in a config file | A secret in a log or an image |
| SAST | Mistakes common to any codebase | `eval` on user input | Anything specific to Duebird's design |
| Paved road | Code that goes around our shared components | A raw `fetch` in a route | A shared component that is itself wrong |
| Dependencies | Known vulnerabilities in packages | An outdated library with a CVE | Bugs in our own code |
| IaC | Insecure settings in Kubernetes files | A container allowed to run as root | What the live cluster actually does |

None of them finds broken business logic, such as refunding more than was paid. That is what the [security test plan](../../security/test-plan/README.md) is for.

**A scan that didn't run must not look clean.** `paved-road.yaml` and `iac.yaml` print a separate `INCOMPLETE` warning when the scanner breaks or reads no files. Trivy needs this: our chart refuses to render without a digest, and Trivy then exits 0 having checked nothing. `iac.yaml` passes a placeholder digest and scans the chart once for each environment.

**Why Trivy and not Checkov too?** Trivy is already used for dependencies, so one tool covers both. A second scanner over this few files would mostly repeat the first.

## Verified (2026-12-26)

Tested with gitleaks v8.30.1:

- The repo's full history is **clean** (exit 0) — after allowlisting one false positive, an S3 object key (`marks/encrypted`) the generic rule mistook for a key.
- Realistic planted secrets (a GitHub-token shape, a 40-char key) are **caught** (exit 1 → the build fails).
- The deliberate placeholders in this learning repo (`Spike-pass-123`, `PLACEHOLDER…`) are **not** flagged, thanks to the allowlist.

The caught/clean pair is the point: a scanner that fires on everything, or nothing, is no control. SAST and dependency scanning are config here; they run for real against code from step 5 on.

For `iac.yaml`, with Trivy 0.58.1:

- A copy of the chart weakened on purpose (may run as root, may escalate privileges) is **caught**; a chart that can't render is reported as **INCOMPLETE**.
- First results on the real files, **not yet triaged**: 2 Low on the chart in each environment (user and group ID not set above 10000), and 2 High and 4 Medium on the `deployer` role in each namespace (it can change workloads, services, network policies, config maps and secrets).

Both new workflows' scripts were run locally, **not** on the Gitea runner. Gitea and GitHub only load workflows from `.gitea/workflows/` and `.github/workflows/`, so nothing in this folder runs by itself until it's copied or called from there.
