# Day-one controls

Scanning that's on from the first commit, so the habit forms before there's much code. Reusable workflows the Duebird repos include. SHA-pinned actions, read-only token, no secrets.

| Control | Mode | What |
|---|---|---|
| `secret-scan.yaml` | **Blocking** | gitleaks fails the build if a secret is committed. Config and allowlist in [`../../.gitleaks.toml`](../../.gitleaks.toml) |
| `sast.yaml` | Warn-only | Semgrep comments; it doesn't block yet |
| `deps.yaml` | Warn-only | Trivy reports vulnerable dependencies; it doesn't block yet |

**Why one blocks and two warn.** A secret in Git is already a breach — there's nothing to tune, so it blocks from day one. SAST and dependency scanners are noisy on a new codebase; they run in warn-only mode until the team has triaged the first wave, then the decision to flip them to blocking is made with real data (step 6).

Secret scanning also runs **before** a commit, via [`../../.pre-commit-config.yaml`](../../.pre-commit-config.yaml) — install once with `pip install pre-commit && pre-commit install`. The CI copy is the backstop for anyone who skips the hook.

## Verified (2026-12-26)

Tested with gitleaks v8.30.1:

- The repo's full history is **clean** (exit 0) — after allowlisting one false positive, an S3 object key (`marks/encrypted`) the generic rule mistook for a key.
- Realistic planted secrets (a GitHub-token shape, a 40-char key) are **caught** (exit 1 → the build fails).
- The deliberate placeholders in this learning repo (`Spike-pass-123`, `PLACEHOLDER…`) are **not** flagged, thanks to the allowlist.

The caught/clean pair is the point: a scanner that fires on everything, or nothing, is no control. SAST and dependency scanning are config here; they run for real against code from step 5 on.
