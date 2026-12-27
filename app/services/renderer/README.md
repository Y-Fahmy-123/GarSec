# Renderer

HTML in, PDF out ([ADR-006](../../../docs/adr/ADR-006-pdf-rendering.md)): Playwright with headless Chromium. The page holds text from customers and vendors, so this container is built to be broken into: it has nothing to steal and nowhere to go.

| Request | Answer |
|---|---|
| `POST /render`, HTML in UTF-8, up to 8 MiB | The PDF, up to 10 MiB. `422` if it takes more than 15 seconds or gets too large, `503` if 8 are waiting |
| `GET /healthz` | `200` |

- **No secrets, no database, no Redis, no files.** `worker-general` sends the page and stores the result.
- **No network,** twice: every request a page makes is aborted, and the container has no route out.
- **No scripts,** a new browser context for each document, and one document at a time.
- **Chromium's sandbox is on.** It needs `clone`, `unshare` and `chroot`, which [`seccomp/renderer.json`](seccomp/renderer.json) allows for this container only. Without that file it doesn't start. There is no `--no-sandbox`.

## Test

`make test SERVICE=renderer` from `app/`. It sends a hostile page next to a server that counts visitors, and checks the namespaces of the real page processes.

## Keep it up to date

A Chromium flaw is a flaw here. Raise `playwright` in `requirements.in` with every Chromium security release, and make the pinned files again as in the [worker's README](../worker/README.md#change-a-dependency). When Docker's default seccomp profile changes, replace `seccomp/docker-default.json` and run `python seccomp/make.py`.
