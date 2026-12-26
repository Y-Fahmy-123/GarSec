// The outbound HTTP client. TC-X.11 (SC-X.11, ADR-009).
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { isPublicAddress } from "../../src/http/addresses.js";
import { createSafeClient } from "../../src/http/safe-client.js";

let server, origin, hits = 0;
before(async () => {
  server = createServer((req, res) => {
    hits += 1;
    if (req.url === "/redirect") return res.writeHead(302, { location: `${origin}/ok` }).end();
    if (req.url === "/large") return res.end("x".repeat(1024 * 1024 + 1));
    if (req.url === "/drip") {
      const timer = setInterval(() => res.write("x"), 50);
      return res.on("close", () => clearInterval(timer));
    }
    return res.end("ok");
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  origin = `http://127.0.0.1:${server.address().port}`;
});
after(() => { server.close(); server.closeAllConnections(); });

const refuses = (client, url, code) => assert.rejects(client.request(url), { name: "OutboundError", code });

test("private, loopback, link-local, metadata and mapped addresses aren't public", () => {
  for (const address of [
    "127.0.0.1", "10.1.2.3", "172.16.0.1", "192.168.1.1", "169.254.169.254", "100.64.0.1", "0.0.0.0", "224.0.0.1",
    "255.255.255.255", "::1", "::", "fe80::1", "fd00::1", "::ffff:127.0.0.1", "::ffff:a00:1", "64:ff9b::a00:1",
    "2002:a00:1::", "2001:db8::1", "not-an-address",
  ]) assert.equal(isPublicAddress(address), false, address);
  for (const address of ["1.1.1.1", "172.32.0.1", "2606:4700:4700::1111"]) assert.equal(isPublicAddress(address), true, address);
});

test("only listed origins are called, and scheme and port are part of the origin", async () => {
  const client = createSafeClient({ allowedOrigins: [origin], internal: true });
  assert.equal((await client.request(`${origin}/ok`)).text, "ok"); // control
  const before = hits;
  await refuses(client, `http://localhost:${server.address().port}/ok`, "host_not_allowed");
  await refuses(client, "http://127.0.0.1:1/ok", "host_not_allowed");
  await refuses(client, `https://127.0.0.1:${server.address().port}/ok`, "host_not_allowed");
  assert.equal(hits, before);
});

test("without `internal`, a listed private address or plain HTTP is still refused", async () => {
  const before = hits;
  await refuses(createSafeClient({ allowedOrigins: [origin] }), origin, "https_required");
  for (const url of ["https://127.0.0.1", "https://[::1]", "https://[::ffff:169.254.169.254]", "https://2130706433"]) {
    await refuses(createSafeClient({ allowedOrigins: [url] }), url, "address_refused");
  }
  assert.equal(hits, before);
});

test("a name that resolves to a private address is refused at connect time, on every call", async () => {
  const answers = [[{ address: "10.0.0.5", family: 4 }], [{ address: "1.1.1.1", family: 4 }, { address: "127.0.0.1", family: 4 }]];
  let lookups = 0;
  const client = createSafeClient({
    allowedOrigins: ["https://vendor.test"],
    lookup: (_name, _options, callback) => callback(null, answers[lookups++]),
  });
  await refuses(client, "https://vendor.test/", "address_refused");
  await refuses(client, "https://vendor.test/", "address_refused");
  assert.equal(lookups, 2);
});

test("redirects aren't followed, even to a listed host", async () => {
  const before = hits;
  await refuses(createSafeClient({ allowedOrigins: [origin], internal: true }), `${origin}/redirect`, "redirect_refused");
  assert.equal(hits, before + 1);
});

test("a slow response times out and a large one is cut off", async () => {
  const client = createSafeClient({ allowedOrigins: [origin], internal: true, totalTimeoutMs: 300 });
  await refuses(client, `${origin}/drip`, "timeout");
  await refuses(client, `${origin}/large`, "request_failed");
});
