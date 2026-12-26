// Limits are enforced, not only declared. TC-ORG-1.3 (T-IDN-30, T-TEN-04).
// The expected numbers come from docs/01-requirements/sensitive-flows.md.
import { after, before, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { parse } from "yaml";
import { createApp } from "../../src/app.js";
import { clientKey } from "../../src/ratelimit/client-ip.js";
import { memoryStore, nile, startWorld } from "../support/world.js";

const contract = parse(await readFile(new URL("../../../../../api/openapi.yaml", import.meta.url), "utf8"));
const PER_MINUTE = { "public-auth": 10, standard: 300 };

// Two APIs, one of them behind a trusted proxy. Each test starts with fresh
// counters and its own clock.
let direct, proxied, store, time;
const advance = (ms) => { time += ms; };
before(async () => {
  const rateLimitStore = { hit: (...args) => store.hit(...args) };
  [direct, proxied] = await Promise.all([
    startWorld({ rateLimitStore }), startWorld({ rateLimitStore, trustedProxies: ["127.0.0.1"] }),
  ]);
});
beforeEach(() => {
  time = 0;
  store = memoryStore(() => time);
});
after(() => Promise.all([direct?.close(), proxied?.close()]));

function assertLimited(res, maxSeconds) {
  assert.equal(res.status, 429);
  assert.equal(res.json.code, "rate_limited");
  assert.deepEqual(Object.keys(res.json).sort(), ["code", "message", "requestId"]);
  const retryAfter = Number(res.headers.get("retry-after"));
  assert.ok(Number.isInteger(retryAfter) && retryAfter >= 1 && retryAfter <= maxSeconds, `Retry-After ${retryAfter}`);
}

test("every served route in the contract stops at the limit of its class", async () => {
  const routes = createApp()._router.stack.filter((layer) => layer.route)
    .flatMap(({ route }) => Object.keys(route.methods).map((method) => [method, route.path]))
    .filter(([method, path]) => contract.paths[path]?.[method]);
  assert.ok(routes.length >= 2);
  for (const [method, path] of routes) {
    const send = () => direct.call(method.toUpperCase(), path);
    const max = PER_MINUTE[contract.paths[path][method]["x-rate-limit-class"]];
    for (let i = 1; i <= max; i += 1) assert.notEqual((await send()).status, 429, `${path} request ${i}`);
    assertLimited(await send(), 60);
    advance(60_000);
    assert.notEqual((await send()).status, 429, `${path} after the window`);
  }
});

test("the 6th signup in an hour from one IP is refused and creates nothing", async () => {
  for (let i = 1; i <= 5; i += 1) assert.equal((await direct.signUp({ ...nile, email: `owner${i}@nile.test` })).status, 202);
  advance(60_000); // the per-minute window is over; the hourly one isn't
  assertLimited(await direct.signUp({ ...nile, email: "owner6@nile.test" }), 3600);
  // A known email gets the same refusal.
  assertLimited(await direct.signUp({ ...nile, email: "owner1@nile.test" }), 3600);
  assert.equal(direct.keycloak.users.size, 5);
  assert.equal((await direct.db.inspect("SELECT 1 FROM organizations")).length, 5);
  assert.ok(direct.logs.some(({ event, limit, count }) => event === "rate_limit.exceeded" && limit === "signup" && count === 6));
  advance(3_600_000);
  assert.equal((await direct.signUp({ ...nile, email: "owner6@nile.test" })).status, 202);
});

const from = ({ call }, address) => call("POST", "/v1/organizations", { headers: { "x-forwarded-for": address } });

test("a client can't escape the limit with its own forwarding header", async () => {
  for (let i = 1; i <= 10; i += 1) assert.equal((await from(direct, `198.51.100.${i}`)).status, 400);
  assertLimited(await from(direct, "198.51.100.99"), 60);
});

test("behind a trusted proxy, each client has its own limit and earlier hops are ignored", async () => {
  // The proxy appends the address it saw; the client controls only what precedes it.
  for (let i = 1; i <= 10; i += 1) assert.equal((await from(proxied, `203.0.113.${i}, 198.51.100.1`)).status, 400);
  assertLimited(await from(proxied, "203.0.113.99, 198.51.100.1"), 60);
  assert.equal((await from(proxied, "198.51.100.2")).status, 400);
});

test("an IPv6 client is counted by its /64, and a mapped IPv4 address as IPv4", () => {
  const key = (ip) => clientKey({ ip, socket: { remoteAddress: "192.0.2.1" } });
  assert.equal(key("2001:db8:1:2::1"), "2001:db8:1:2::/64");
  assert.equal(key("2001:0DB8:1:2:ffff:ffff:ffff:ffff"), "2001:db8:1:2::/64");
  assert.notEqual(key("2001:db8:1:3::1"), key("2001:db8:1:2::1"));
  assert.equal(key("::1"), "0:0:0:0::/64");
  assert.equal(key("::ffff:198.51.100.7"), "198.51.100.7");
  assert.equal(key("not an address"), "192.0.2.1");
});

test("when the counter can't be reached, requests are refused", async () => {
  store = { hit: async () => { throw new Error("redis is down"); } };
  const accounts = proxied.keycloak.users.size;
  for (const res of [await proxied.signUp(nile), await proxied.call("GET", "/v1/me")]) {
    assert.equal(res.status, 503);
    assert.doesNotMatch(res.text, /redis/);
  }
  assert.equal(proxied.keycloak.users.size, accounts);
});
