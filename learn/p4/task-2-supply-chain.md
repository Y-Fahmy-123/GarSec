# Task 2 — CI/CD and supply-chain security

## Your role

Most of what Duebird ships was written by strangers: packages, base images, scanners. You decide what gets checked on the way to production, what each check can't see, and which ones may stop the team.

## Why now

These controls have run since the first commits. Turned on later, a scanner greets the team with 300 old findings, and everyone learns to ignore it.

## Read first

- The workflows in [`.gitea/workflows/`](../../.gitea/workflows/): `secret-scan`, `sast`, `paved-road`, `deps`, `iac`, then [`ci.yaml`](../../.gitea/workflows/ci.yaml).
- The [API's Dockerfile](../../app/services/api/Dockerfile).
- The [chart's helper](../../deploy/duebird/templates/_helpers.tpl), which decides what may be deployed.

**Stop before** `platform/ci/README.md`. It's part of this task's model answer.

## Do it

Save everything in `my-work/p4-2-supply-chain.md`.

1. **Map the scanners.** One row each: what it reads, an example it catches, one it misses, and whether it blocks or warns. Say why only one blocks.
2. **Scan nothing.** The build runner's Docker is a separate daemon (Docker-in-Docker), so it can't see the job's folders. Here is what a scanner does with a folder that isn't there:

   ```powershell
   docker run --rm -v /no/such/folder:/repo zricethezav/gitleaks:v8.30.1 detect --source=/repo --no-git
   ```

   Read the last line and the size scanned. Then find how the workflows get the code into the container instead, and which of them would notice a scan that read nothing.
3. **Try to deploy a tag:**

   ```powershell
   $d = "sha256:" + "0" * 64
   $others = "worker.image.repository=x.test/w,worker.image.digest=$d,renderer.image.repository=x.test/r,renderer.image.digest=$d,web.image.repository=x.test/e,web.image.digest=$d"
   docker run --rm -v "${PWD}/deploy:/deploy" alpine/helm:3.16.3 template duebird /deploy/duebird -f /deploy/duebird/values-staging.yaml --set $others --set image.repository=x.test/api --set image.digest=latest
   ```

   Run it again with `image.digest=$d`, so you know it was the tag that was refused. Follow the digest through `ci.yaml`, from build to deploy. What does a digest prove, and what doesn't it?
4. **Explain the Dockerfile.** Why does it upgrade system packages *and* delete npm? Why does CI build with `--pull --no-cache`? What does that cost?
5. **Make a parts list (SBOM)** for the API image. The pipeline doesn't make one yet:

   ```powershell
   docker build --pull -t duebird-api:learn app/services/api
   docker save duebird-api:learn -o my-work/api.tar
   docker run --rm -v "${PWD}/my-work:/w" aquasec/trivy:0.58.1 image --input /w/api.tar --format cyclonedx --output /w/api-sbom.json
   docker run --rm -v "${PWD}/my-work:/w" aquasec/trivy:0.58.1 sbom --severity HIGH,CRITICAL /w/api-sbom.json
   ```

   Run the last command again with `--ignore-unfixed`, as CI does, and explain the difference. Delete `api.tar` afterwards.
6. **Propose one change:** where the pipeline should make and keep the SBOM, and which question it would answer on the day of the next big CVE.

## Tips

- **"No findings" and "didn't run" look the same** unless someone made them look different.
- "Not fixed yet" isn't "not a problem". Decide who looks at those, and when.
- A dependency scan of the code and a scan of the image find different things. Look for something only one of them sees.
- **Blocking is a promise.** If a check blocks and is often wrong, people learn to go around it.
- An SBOM nobody searches is a file, not a control.

## Stuck? Learn it here

- [A03:2025 Software Supply Chain Failures](https://top10.owasp.org/2025/A03_2025-Software_Supply_Chain_Failures/), OWASP Top 10: what goes wrong, and the usual defences.
- [CI/CD Security Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/CI_CD_Security_Cheat_Sheet.html), OWASP: compare its list with the workflows.
- [Image digests](https://docs.docker.com/dhi/explore/security-concepts/digests/), Docker: the difference between a tag and a digest.
- [SBOM with Trivy](https://trivy.dev/docs/latest/supply-chain/sbom/): the commands in step 5, and the two common formats.

## Done when

- [ ] Every scanner has something it misses.
- [ ] You can explain copying in against mounting to a developer in two sentences.
- [ ] You saw the chart refuse a tag and accept a digest.
- [ ] You can look up the exact Express version in your SBOM.

## Ask for a review

Use the prompt in [working with an AI reviewer](../ai-reviewer.md) with this task part:

```text
The guide is learn/p4/task-2-supply-chain.md and my file is my-work/p4-2-supply-chain.md.
Check especially:
- Which "it catches this" claim is wrong for that scanner?
- Where do I trust a green result that could mean nothing was scanned?
- What do I think a digest proves that it doesn't?
Don't open platform/ci/README.md or security/risk-register.md.
```

## Model answer

[What each layer catches](../../platform/ci/README.md#what-each-layer-catches), [RA-007](../../security/risk-register.md) for what a digest leaves open, and [pull request 31](https://github.com/Y-Fahmy-123/GarSec/pull/31) for the image numbers before and after. There's no model answer for step 6. The [ASVS baseline](../../docs/00-inception/asvs-l2-baseline.csv) asks for an SBOM in V15.1.2, and it's still open.
