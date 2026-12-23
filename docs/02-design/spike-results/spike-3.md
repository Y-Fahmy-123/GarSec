# Spike 3 result — isolated PDF renderer

| | |
|---|---|
| Date | 2026-12-23 |
| Branch | [`spike/3-renderer`](https://github.com/Y-Fahmy-123/GarSec/tree/spike/3-renderer/spikes/3-renderer) (full output in `output.txt`) |
| Versions | Playwright 1.60.0 with its bundled Chromium, on Linux |
| Answer | **Yes, with changes** |

## Results

| # | Criterion | Result | Evidence |
|---|---|---|---|
| 1 | Sandbox on, non-root, no `--privileged` or `SYS_ADMIN` | Pass | Page processes run in their own user and network namespaces; all capabilities dropped. Needs a custom seccomp profile. |
| 2 | Hostile HTML reaches nothing | Pass | 0 requests reached the test server. The container itself has no route out: `Network is unreachable`. |
| 3 | Logo, Arabic and English text look right | Pass | Checked by eye: letters joined, right-to-left order correct |
| 4 | Under 500 MB and 3 seconds | Pass | 197 MB peak, 0.1 seconds per invoice |
| 5 | A page that never finishes is stopped, and the next invoice renders | Pass | Stopped at 15.0 seconds; next invoice fine |

## Controls

The same hostile HTML with normal networking reached the test server eight times, through CSS, images, an iframe, a redirect, `fetch` and a page refresh. **The server's secret text was printed in the PDF**, which is how this attack steals data.

## What surprised us

- With Docker's default seccomp profile, Chromium's sandbox doesn't start at all. The usual advice online is `--no-sandbox`. The better fix is to allow three system calls: `clone`, `unshare` and `chroot`. Removing any one of them breaks it.
- **The first sandbox check was wrong.** It searched process command lines and found itself. The second one ran when no page was open and printed nothing. A blank result isn't a pass.

## What changes in the ADR

- The renderer uses Docker's default seccomp profile plus those three calls. This lets the container create user namespaces, which exposes more of the kernel. We accept that for this one container, because it holds no secrets and has no network.
- JavaScript is off in the renderer (SC-PDF-1.3).

## What P4 must remember

- `chromium_sandbox=True` must be set explicitly, and a test must check the namespaces, not the setting.
- Playwright's documentation says its Docker image is for testing and shouldn't be used to visit untrusted websites. Our pages are made by us but contain customers' text, so P3 builds a small image of its own and updates Chromium with every security release.
- Run the check again on Docker Desktop for Windows, which uses a different Linux kernel.
