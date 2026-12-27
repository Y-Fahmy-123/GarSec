"""HTML in, PDF out (ADR-006). It holds no secret and reaches nothing: whatever goes
wrong in Chromium can touch the one document that is being drawn.

    POST /render    the HTML, UTF-8, with a Content-Length  ->  the PDF
    GET  /healthz

One browser, a new context for each document, one document at a time, 15 seconds."""
import asyncio
import json
import sys

from playwright.async_api import async_playwright

PORT = 9000
LIMIT_SECONDS = 15
MAX_HTML_BYTES = 8 * 1024 * 1024
MAX_PDF_BYTES = 10 * 1024 * 1024
MAX_WAITING = 8


class Refused(Exception):
    def __init__(self, status, code):
        super().__init__(code)
        self.status, self.code = status, code


def log(event, **fields):
    # Never the document, nor an error's text, which can quote it.
    print(json.dumps({"event": event, **fields}), file=sys.stderr, flush=True)


class Renderer:
    def __init__(self, chromium):
        self._chromium, self._browser, self._turn, self.waiting = chromium, None, asyncio.Lock(), 0

    async def start(self):
        # Playwright leaves the sandbox off unless it's asked for.
        self._browser = await self._chromium.launch(chromium_sandbox=True, args=["--disable-dev-shm-usage"])

    async def _draw(self, html):
        if not self._browser.is_connected():
            log("renderer.browser_restarted")
            await self.start()
        context = await self._browser.new_context(java_script_enabled=False, offline=True, accept_downloads=False, service_workers="block")
        try:
            await context.route("**/*", lambda route: route.abort())
            page = await context.new_page()
            await page.set_content(html, wait_until="load")
            return await page.pdf(format="A4", print_background=True, margin=dict.fromkeys(("top", "bottom", "left", "right"), "15mm"))
        finally:
            await context.close()

    async def render(self, html):
        if self.waiting >= MAX_WAITING:
            raise Refused(503, "busy")
        self.waiting += 1
        try:
            async with self._turn:
                try:
                    pdf = await asyncio.wait_for(self._draw(html), LIMIT_SECONDS)
                except TimeoutError:
                    # Whatever hung may still be running. The next document gets a new browser.
                    await self._restart()
                    raise Refused(422, "too_slow") from None
        finally:
            self.waiting -= 1
        if len(pdf) > MAX_PDF_BYTES:
            raise Refused(422, "too_large")
        return pdf

    async def _restart(self):
        try:
            await asyncio.wait_for(self._browser.close(), 5)
        except Exception as error:
            log("renderer.close_failed", error=type(error).__name__)
        await self.start()


async def read_request(reader):
    try:
        head = (await reader.readuntil(b"\r\n\r\n")).decode("ascii").split("\r\n")
        method, path, _ = head[0].split(" ")
        headers = dict((name.strip().lower(), value.strip()) for name, _, value in (line.partition(":") for line in head[1:] if line))
        length = headers.get("content-length", "0")
        if not length.isdecimal() or "transfer-encoding" in headers:
            raise ValueError
    except (ValueError, asyncio.LimitOverrunError):
        raise Refused(400, "bad_request") from None
    if int(length) > MAX_HTML_BYTES:
        raise Refused(413, "too_large")
    return f"{method} {path}", await reader.readexactly(int(length))


async def answer(renderer, reader):
    request, body = await asyncio.wait_for(read_request(reader), 10)
    if request == "GET /healthz":
        return 200, "application/json", b'{"status":"ok"}'
    if request != "POST /render":
        raise Refused(404, "not_found")
    try:
        html = body.decode("utf-8")
    except UnicodeDecodeError:
        raise Refused(400, "bad_request") from None
    pdf = await renderer.render(html)
    log("renderer.rendered", bytes=len(pdf))
    return 200, "application/pdf", pdf


async def main():
    async with async_playwright() as playwright:
        renderer = Renderer(playwright.chromium)
        await renderer.start()

        async def handle(reader, writer):
            try:
                try:
                    status, kind, body = await answer(renderer, reader)
                except (asyncio.IncompleteReadError, ConnectionError):
                    return
                except Refused as error:
                    status, kind, body = error.status, "application/json", json.dumps({"code": error.code}).encode()
                    log("renderer.refused", code=error.code)
                except Exception as error:
                    status, kind, body = 500, "application/json", b'{"code":"failed"}'
                    log("renderer.failed", error=type(error).__name__)
                writer.write(f"HTTP/1.1 {status} -\r\nContent-Type: {kind}\r\nContent-Length: {len(body)}\r\nConnection: close\r\n\r\n".encode() + body)
                await writer.drain()
            except ConnectionError:
                pass
            finally:
                writer.close()

        async with await asyncio.start_server(handle, "0.0.0.0", PORT) as server:
            log("renderer.ready", chromium=renderer._browser.version)
            await server.serve_forever()


if __name__ == "__main__":
    asyncio.run(main())
