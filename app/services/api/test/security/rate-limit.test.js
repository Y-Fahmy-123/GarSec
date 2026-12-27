// Limits are enforced, not only declared. TC-ORG-1.3 (T-IDN-30, T-TEN-04).
// The expected numbers come from docs/01-requirements/sensitive-flows.md.
import { after, before, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { parse } from "yaml";
import { createApp } from "../../src/app.js";
import { clientKey } from "../../src/ratelimit/client-ip.js";
import { delta, memoryStore, nile, startWorld } from "../support/world.js";

const contract = parse(await readFile(new URL("../../../../../api/openapi.yaml", import.meta.url), "utf8"));
// `sensitive`, `money`, `expensive` and `costly` count the organization, after sign-in. Without one, those
// routes stop at the `standard` limit of the address.
const PER_MINUTE = { "public-auth": 10, standard: 300, sensitive: 300, money: 300, expensive: 300, costly: 300, "webhook-in": 600 };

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

test("every served route in the contract stops an address without a session at its limit", async () => {
  const routes = createApp()._router.stack.filter((layer) => layer.route)
    .flatMap(({ route }) => Object.keys(route.methods).map((method) => [method, route.path.replace(/:(\w+)/g, "{$1}")]))
    .filter(([method, path]) => contract.paths[path]?.[method]);
  assert.ok(routes.length >= 13);
  for (const [method, path] of routes) {
    const send = () => direct.call(method.toUpperCase(), path.replace(/\{\w+\}/g, "00000000-0000-4000-8000-000000000000"));
    const max = PER_MINUTE[contract.paths[path][method]["x-rate-limit-class"]];
    for (let i = 0; i < max; i += 50) {
      const answers = await Promise.all(Array.from({ length: Math.min(50, max - i) }, send));
      for (const { status } of answers) assert.notEqual(status, 429, `${path} within the limit`);
    }
    assertLimited(await send(), 60);
    advance(60_000);
    assert.notEqual((await send()).status, 429, `${path} after the window`);
    advance(60_000); // the next route may share this class, and so its counter
  }
});

const signup = (world, email) => world.call("POST", "/v1/signup", { body: { email, organizationName: "Org" } });

test("the 6th signup in an hour from one IP is refused and stores nothing", async () => {
  for (let i = 1; i <= 5; i += 1) assert.equal((await signup(direct, `owner${i}@x.test`)).status, 202);
  advance(60_000); // the per-minute window is over; the hourly one isn't
  assertLimited(await signup(direct, "owner6@x.test"), 3600);
  assertLimited(await signup(direct, "owner1@x.test"), 3600); // a known email gets the same refusal
  assert.equal((await direct.db.inspect("SELECT 1 FROM signups")).length, 5);
  assert.ok(direct.logs.some(({ event, limit, count }) => event === "rate_limit.exceeded" && limit === "signup" && count === 6));
  advance(3_600_000);
  assert.equal((await signup(direct, "owner6@x.test")).status, 202);
});

test("one email address gets at most 5 signup mails an hour, from any IP, without a different answer", async () => {
  for (let i = 1; i <= 7; i += 1) {
    const res = await proxied.call("POST", "/v1/signup", {
      body: { email: i % 2 ? "target@x.test" : "Target@X.test", organizationName: "Org" }, headers: { "x-forwarded-for": `198.51.100.${i}` } });
    assert.deepEqual([res.status, res.text], [202, ""]);
  }
  assert.equal((await proxied.db.inspect("SELECT 1 FROM signups WHERE email = 'target@x.test'")).length, 5);
  assert.ok(!JSON.stringify(proxied.logs).includes("target@"));
});

test("one token can be tried 5 times an hour", async () => {
  const attempt = (token, i) => proxied.call("POST", "/v1/signup/verify", { body: { token }, headers: { "x-forwarded-for": `198.51.100.${i}` } });
  for (let i = 1; i <= 5; i += 1) assert.equal((await attempt("t".repeat(43), i)).status, 404);
  assertLimited(await attempt("t".repeat(43), 6), 3600);
  assert.equal((await attempt("u".repeat(43), 6)).status, 404);
});

test("`standard` counts the signed-in person, not the address", async () => {
  await proxied.signUp({ ...nile });
  await proxied.signUp({ ...delta });
  const me = (token, address) => proxied.call("GET", "/v1/me", { token, headers: { "x-forwarded-for": address } });
  const [one, other] = [await proxied.signIn(nile.email), await proxied.signIn(delta.email)];
  // Moving between addresses, or getting a new token, doesn't help.
  for (let i = 0; i < 300; i += 50) {
    const token = i % 100 ? one : await proxied.signIn(nile.email);
    for (const { status } of await Promise.all(Array.from({ length: 50 }, (_, n) => me(token, `198.51.100.${n}`)))) assert.equal(status, 200);
  }
  assertLimited(await me(one, "198.51.100.200"), 60);
  // A colleague behind the same address isn't affected, nor is a stranger's forged token.
  assert.equal((await me(other, "198.51.100.200")).status, 200);
  assert.equal((await me("a.b.c", "198.51.100.200")).status, 401);
  advance(60_000);
  assert.equal((await me(one, "198.51.100.200")).status, 200);
});

test("an organization sends at most 30 invites an hour, whoever sends them (TC-ORG-2.2)", async () => {
  const email = "limits@x.test";
  const { json: { id } } = await direct.signUp({ email, organizationName: "Limits" });
  advance(3_600_000);
  await direct.join(id, email, "second@x.test", "owner"); // the first
  const invite = async (from, i) => direct.call("POST", `/v1/orgs/${id}/invites`, { token: await direct.signIn(from), body: { email: `p${i}@x.test`, role: "viewer" } });
  // Strangers can't use up the organization's allowance.
  const { json: { id: elsewhere } } = await direct.signUp({ email: "stranger@x.test", organizationName: "Elsewhere" });
  for (let i = 0; i < 35; i += 1) assert.equal((await invite("stranger@x.test", i)).status, 404);
  for (let i = 2; i <= 30; i += 1) assert.equal((await invite(i % 2 ? email : "second@x.test", i)).status, 201, `invite ${i}`);
  assertLimited(await invite("second@x.test", 31), 3600);
  assert.equal((await direct.call("POST", `/v1/orgs/${elsewhere}/invites`, { token: await direct.signIn("stranger@x.test"), body: { email: "p@x.test", role: "viewer" } })).status, 201);
});

const from = ({ call }, address) => call("POST", "/v1/signup", { headers: { "x-forwarded-for": address } });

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
  const token = await proxied.signIn(nile.email);
  const rows = async () => (await proxied.db.inspect("SELECT 1 FROM signups")).length;
  const before = await rows();
  store = { hit: async () => { throw new Error("redis is down"); } };
  for (const res of [await signup(proxied, "down@x.test"), await proxied.call("GET", "/v1/me"), await proxied.call("GET", "/v1/me", { token })]) {
    assert.equal(res.status, 503);
    assert.doesNotMatch(res.text, /redis/);
  }
  assert.equal(await rows(), before);
});
