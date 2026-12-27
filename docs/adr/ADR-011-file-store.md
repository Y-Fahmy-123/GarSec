# ADR-011: RustFS replaces MinIO, and the file type comes first in the path

| | |
|---|---|
| Status | Accepted |
| Date | 2026-12-24 |
| Author | Platform engineer |
| Reviewers | AppSec |
| Replaces | The product choice and the path layout in [ADR-007](ADR-007-file-storage.md). Everything else in ADR-007 still holds. |

## Context

ADR-007 chose MinIO. When we went to install it, the official image was no longer available: MinIO stopped publishing free Docker images in October 2025, and its GitHub repository was archived in April 2026. A file store that gets no security fixes can't hold customers' receipts.

## Decision

1. **RustFS 1.1.0,** pinned by digest.
2. **Paths are `{kind}/{org_public_id}/{uuid}`,** for example `exports/<organization>/<file>`. The kinds are `receipts`, `logos`, `pdfs`, `reports` and `exports`.

## How we chose

We ran the same requests against three stores that speak the S3 protocol:

| ADR-007 needs | RustFS 1.1.0 | SeaweedFS 4.59 | Versity Gateway 1.12.0 |
|---|---|---|---|
| Accounts limited by path | Yes | Yes | Not tested |
| Signed links: one file, read only, expire, forced download | Yes | Yes | Yes |
| Encryption on disk | Yes | Yes | **No** |
| Clean-up rules | Yes, and files really go | Accepts the rule; deletion not tested | **No** |
| Other open doors | None: one port | A second port served any file **without credentials** by default | Not tested |
| Idle memory | 40 MB | 70 MB | 12 MB |

**Known flaws also counted.** SeaweedFS fixed several in 2026 that let one account reach another's files through `../` in a path (CVE-2026-54917, CVE-2026-55874, CVE-2026-58372). That's exactly the wall we depend on.

RustFS isn't clean either. In a year it fixed three cases of secrets left in its source code (CVE-2025-68926, CVE-2026-45039, CVE-2026-45041), all before version 1.0. It's a young project, and that's the main argument against it.

## Why the path changed

ADR-007 stored files under `tenants/{org}/{kind}/`, and also promised to delete exports after 7 days. The two can't work together: clean-up rules match the **start** of a path and don't understand `*`. We tested it. The store accepted the rule, reported no error, and kept the file. Exports of whole customer lists would have stayed forever.

With the kind first, one rule for `exports/` covers every organization.

## Conditions

- **No default password.** RustFS starts with a well-known one if none is set. Our setup refuses to start without it.
- **The management functions share the port with the files,** so Caddy's `files.` host forwards only `GET` requests to the five kinds above. The web console is off.
- **The encryption key stays apart from the disk and its backups.** Encryption protects a stolen disk or backup. It doesn't stop anyone who can log in to the store.
- **Separate accounts:** the API writes `receipts` and `logos`. The worker writes `pdfs`, `reports` and `exports`. Neither can delete; clean-up rules do that. **Changed in sprint 6** for receipts: see below.
- **[The check](../../platform/file-store/README.md) runs before every upgrade.**

## Consequences

- Our code uses only standard S3 calls, so changing the store again means changing configuration.
- Deleting one organization's files means deleting under five paths instead of one.

## Not tested

Heavy load, a crash in the middle of a write, and upgrading from one version to the next.

## When it was built (sprint 4, 2026-12-27)

- The `files.` host is a small Caddy of its own, [`files-gateway`](../../deploy/duebird-data/files/files-gateway.Caddyfile). It adds `nosniff`, which RustFS doesn't send, and forwards signed `GET` requests for the kinds that exist.
- Only `logos` and `pdfs` exist so far. The API's account adds logos and reads both. The worker's adds PDFs and reads logos. The other kinds are added with their features, in [`setup.js`](../../app/services/api/src/files/setup.js) and the gateway.
- **A replaced logo stays in the store,** because no account may delete and no clean-up rule can tell which one is in use.
- `/health` answers "ok" before the store can hold anything. Use `/health/ready`.

## Receipts (sprint 6, 2026-12-27)

- **The API's account can delete under `receipts/`, and nowhere else.** The first condition above said that nobody can. But people ask for one receipt to be deleted, and a clean-up rule can't tell which. Keeping a file that someone deleted would be worse than this right, which adds little: the same account could already overwrite the file.
- **The row is closed first, then the file goes, then the row.** So a deletion that was cut short leaves nothing that anyone can open, and asking again finishes it.
- The name in the path is a random ID of its own. No answer of the API contains it, apart from the signed link.
- A photo loses its camera data, such as where it was taken, but keeps which way up it goes.

## Reports and exports (sprint 7, 2026-12-27)

- **The worker adds `reports` and `exports`, and can't read them back.** The API reads them, to sign links, and can't add or delete.
- **Clean-up rules delete exports after 7 days and reports after 90,** as ADR-007 decided. `setup.js` sets them on every deploy. The API stops giving out links shortly before that.
- A link to an export works for 15 minutes, and every other link for 5.
