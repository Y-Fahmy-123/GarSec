"""HTML in, PDF out. One browser, a new context per document, a hard time limit."""
import asyncio, os
from playwright.async_api import async_playwright
SAFE = os.environ.get("SAFE", "1") == "1"
LIMIT = 15

async def main():
    async with async_playwright() as p:
        browser = await p.chromium.launch(chromium_sandbox=True)
        lock = asyncio.Lock()
        async def render(html):
            ctx = await browser.new_context(java_script_enabled=not SAFE)
            try:
                page = await ctx.new_page()
                if SAFE:
                    await ctx.route("**/*", lambda r: r.abort())
                page.set_default_timeout(LIMIT * 1000)
                await page.set_content(html, wait_until="load")
                return await page.pdf(format="A4", print_background=True)
            finally:
                await ctx.close()
        async def handle(r, w):
            try:
                head = (await r.readuntil(b"\r\n\r\n")).decode()
                if head.startswith("GET /sandbox"):
                    page = await browser.new_page()
                    await page.goto("chrome://sandbox"); body = (await page.inner_text("body")).encode(); await page.close()
                else:
                    n = int([l for l in head.split("\r\n") if l.lower().startswith("content-length")][0].split(":")[1])
                    html = (await r.readexactly(n)).decode()
                    async with lock: body = await asyncio.wait_for(render(html), LIMIT)
                w.write(b"HTTP/1.1 200 OK\r\nContent-Length: %d\r\n\r\n" % len(body) + body)
            except Exception as e:
                m = type(e).__name__.encode(); w.write(b"HTTP/1.1 500 X\r\nContent-Length: %d\r\n\r\n" % len(m) + m)
            await w.drain(); w.close()
        async with await asyncio.start_server(handle, "0.0.0.0", 9000) as s:
            print("ready"); await s.serve_forever()
asyncio.run(main())
