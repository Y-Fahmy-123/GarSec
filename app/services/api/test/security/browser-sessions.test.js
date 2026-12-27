// Members with a browser: signing in and out, the cookie, other origins, and the headers of
// every answer. TC-AUTH-3.1 to 3.4 for members, TC-WEB-1.1, TC-WEB-1.2 for the API
// (T-TEN-03, 33, 42, T-IDN-10, 19, 27, AB-16, 55, 56). The pages are tested in services/web.
import { after, before, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { createSessions, KINDS } from "../../src/auth/sessions.js";
import { APP_ORIGIN, FILES, startWorld } from "../support/world.js";

const DAY = 86_400_000;
const COOKIE = "__Host-duebird_session";
let world, a, b, clock = 0;
before(async () => {
  world = await startWorld({ now: () => Date.now() + clock });
  ({ a, b } = await world.populate());
});
beforeEach(() => { clock = 0; world.logs.length = 0; });
after(() => world.close());

async function signedIn(email = a.owner, options) {
  const browser = world.browser();
  const res = await browser.signIn("/v1/auth/sign-in", world.signIn(email, options));
  assert.equal(res.headers.get("location"), `${APP_ORIGIN}/`);
  return Object.assign(browser, { last: res });
}
const status = async (browser, path = "/v1/me", method = "GET", options) => (await browser.go(method, path, options)).status;

test("a member signs in through Keycloak, and the browser holds a random ID and nothing else (SC-AUTH-3.2)", async () => {
  const browser = await signedIn();
  assert.equal((await browser.go("GET", "/v1/me")).json.email, a.owner);
  const line = browser.last.headers.getSetCookie().find((text) => text.startsWith(COOKIE));
  assert.match(line, /^__Host-duebird_session=[\w-]{43}; Path=\/; Max-Age=\d+; Secure; HttpOnly; SameSite=Lax$/);
  const id = browser.cookies.get(COOKIE);
  const stored = [...world.sessionStore.entries].map(([key, { value }]) => key + value).join();
  assert.ok(!stored.includes(id) && !JSON.stringify(world.logs).includes(id));
  assert.deepEqual([...browser.cookies.keys()], [COOKIE]); // the one for the sign-in is gone
});

test("it has the member's own rights, and no more", async () => {
  const viewer = await signedIn(a.viewer);
  assert.equal(await status(viewer, `/v1/orgs/${a.id}/invoices`), 200);
  assert.equal(await status(viewer, `/v1/orgs/${a.id}/customers`, "POST", { body: { name: "x" } }), 404);
  assert.equal(await status(viewer, `/v1/orgs/${b.id}`), 404);
  // The MFA check is as old as the sign-in, not as the request.
  const owner = await signedIn(a.owner, { mfaAge: 660 });
  assert.equal((await owner.go("PUT", `/v1/orgs/${a.id}/sso`, { body: {} })).json.code, "mfa_required");
});

test("someone else's sign-in can't be put into this browser (T-IDN-27)", async () => {
  const [attacker, victim] = [world.browser(), world.browser()];
  const { headers } = await attacker.go("GET", "/v1/auth/sign-in");
  const back = new URL(world.keycloak.approve(headers.get("location"), await world.signIn(b.owner)));
  const link = back.pathname + back.search;
  const failed = `${APP_ORIGIN}/?signin=failed`;
  assert.equal((await victim.go("GET", link)).headers.get("location"), failed); // no sign-in of its own
  await victim.go("GET", "/v1/auth/sign-in");
  assert.equal((await victim.go("GET", link)).headers.get("location"), failed); // another one
  assert.equal(victim.cookies.has(COOKIE), false);
  const waiting = () => [...world.sessionStore.entries.keys()].filter((key) => key.startsWith("signin:")).length;
  const before = waiting();
  assert.equal((await attacker.go("GET", link)).headers.get("location"), `${APP_ORIGIN}/`); // control
  assert.equal(waiting(), before - 1); // used up, not only out of this browser's hands
  assert.equal((await attacker.go("GET", link)).headers.get("location"), failed); // and it works once
});

test("a sign-in that began for members can't end as staff, or the other way round", async () => {
  for (const [start, end, token] of [["/v1/auth/sign-in", "/internal/staff/callback", world.signIn(a.owner)], ["/internal/staff/sign-in", "/v1/auth/callback", world.staffToken()]]) {
    const browser = world.browser();
    const { headers } = await browser.go("GET", start);
    const back = new URL(world.keycloak.approve(headers.get("location"), await token));
    assert.match((await browser.go("GET", end + back.search)).headers.get("location"), /signin=failed$/);
    assert.equal(browser.cookies.size, 0);
  }
});

test("broken answers from Keycloak lead back to the app, without a session", async () => {
  for (const change of [(query) => query.delete("code"), (query) => query.set("code", "made-up"), (query) => query.append("code", "second"), (query) => query.set("state", "x"), (query) => query.delete("state"), (query) => query.append("state", "y")]) {
    const browser = world.browser();
    const { headers } = await browser.go("GET", "/v1/auth/sign-in");
    const back = new URL(world.keycloak.approve(headers.get("location"), await world.signIn(a.owner)));
    change(back.searchParams);
    const res = await browser.go("GET", back.pathname + back.search);
    assert.deepEqual([res.status, res.headers.get("location"), browser.cookies.has(COOKIE)], [302, `${APP_ORIGIN}/?signin=failed`, false]);
  }
});

test("through an organization's provider, the session opens that organization only (SC-SSO-1.4)", async () => {
  await world.enableSso(b.id, b.owner, "books.test");
  const browser = world.browser();
  const { headers } = await browser.go("GET", `/v1/auth/sign-in?organization=${b.id}`);
  const asked = new URL(headers.get("location"));
  assert.deepEqual([asked.pathname.split("/")[2], asked.searchParams.get("kc_idp_hint")], ["duebird-sso", `org-${b.id}`]);
  await browser.signIn(`/v1/auth/sign-in?organization=${b.id}`, world.signInThrough(b.id, "mona@books.test"));
  assert.deepEqual([await status(browser, `/v1/orgs/${b.id}`), await status(browser, `/v1/orgs/${a.id}`)], [200, 404]);
  for (const organization of ["x", "../admin", ""]) assert.equal((await browser.go("GET", `/v1/auth/sign-in?organization=${organization}`)).status, 400);
});

test("signing out kills the cookie on the server and the session at Keycloak (SC-AUTH-3.1, AB-16)", async () => {
  const browser = await signedIn();
  const id = browser.cookies.get(COOKIE);
  world.keycloak.ended.length = 0;
  assert.equal(await status(browser, "/v1/auth/logout", "POST"), 204);
  assert.equal(browser.cookies.size, 0);
  assert.equal((await world.call("GET", "/v1/me", { headers: { cookie: `${COOKIE}=${id}` } })).status, 401);
  assert.match(world.keycloak.ended[0], /^refresh-/);
  assert.equal(await status(browser, "/v1/auth/logout", "POST"), 401);
  // Keycloak being down doesn't keep anyone signed in here.
  const other = await signedIn();
  const otherId = other.cookies.get(COOKIE);
  world.keycloak.state.failWith = 500;
  try {
    assert.equal(await status(other, "/v1/auth/logout", "POST"), 204);
  } finally {
    world.keycloak.state.failWith = null;
  }
  assert.equal((await world.call("GET", "/v1/me", { headers: { cookie: `${COOKIE}=${otherId}` } })).status, 401);
});

test("a member's session ends after 3 days without use and after 30 days (SC-AUTH-3.3)", async () => {
  const [idle, busy] = [await signedIn(), await signedIn()];
  clock = 3 * DAY - 60_000;
  assert.equal(await status(idle), 200);
  clock = 6 * DAY;
  assert.equal(await status(idle), 401);
  for (clock = 0; clock < 30 * DAY; clock += 2.5 * DAY) assert.equal(await status(busy), 200, `${clock / DAY} days`);
  clock = 30 * DAY;
  assert.equal(await status(busy), 401);
});

test("every sign-in gets a new ID, and a planted one is never taken over (SC-AUTH-3.4, T-IDN-10)", async () => {
  const browser = await signedIn();
  const first = browser.cookies.get(COOKIE);
  await browser.signIn("/v1/auth/sign-in", world.signIn(a.owner));
  assert.notEqual(browser.cookies.get(COOKIE), first);
  assert.equal((await world.call("GET", "/v1/me", { headers: { cookie: `${COOKIE}=${first}` } })).status, 401);
  const planted = "p".repeat(43);
  const victim = world.browser();
  victim.cookies.set(COOKIE, planted);
  await victim.signIn("/v1/auth/sign-in", world.signIn(a.owner));
  assert.equal((await world.call("GET", "/v1/me", { headers: { cookie: `${COOKIE}=${planted}` } })).status, 401);
});

test("the total limit and the kind of a session hold by themselves, whatever the store does", async () => {
  const kept = new Map(); // forgets nothing
  const store = { get: async (key) => kept.get(key), set: async (key, value) => { kept.set(key, value); }, touch: async () => {}, remove: async (key) => { kept.delete(key); } };
  let time = 0;
  const sessions = createSessions({ store, appOrigin: APP_ORIGIN, now: () => time });
  const request = (cookie) => ({ get: (name) => (name === "cookie" ? cookie : undefined) });
  for (const [kind, other, days] of [["member", "staff", 30], ["staff", "member", 1 / 3]]) {
    time = 0;
    const lines = [];
    await sessions.start(kind, request(), { append: (_name, line) => lines.push(line) }, { subject: "x" });
    const id = /=([\w-]{43});/.exec(lines[0])[1];
    assert.equal((await sessions.read(kind, request(`${KINDS[kind].cookie}=${id}`))).subject, "x"); // control
    assert.equal(await sessions.read(other, request(`${KINDS[other].cookie}=${id}`)), null, `a ${kind}'s ID in the other cookie`);
    time = days * DAY;
    assert.equal(await sessions.read(kind, request(`${KINDS[kind].cookie}=${id}`)), null, kind);
  }
});

test("a removed member's open session is over at once (SC-ORG-3.2)", async () => {
  const member = await world.join(a.id, a.owner, "gone@nile.test", "viewer");
  const browser = await signedIn("gone@nile.test");
  assert.equal(await status(browser), 200);
  await world.db.inspect("SELECT pg_sleep(1.1)");
  await world.call("DELETE", `/v1/orgs/${a.id}/members/${member.id}`, { token: await world.signIn(a.owner) });
  assert.equal(await status(browser), 401);
});

test("a cookie changes nothing unless the web app itself asks (T-TEN-33)", async () => {
  const browser = await signedIn();
  const count = async () => (await world.db.inspect("SELECT 1 FROM customers")).length;
  const before = await count();
  for (const origin of ["https://evil.test", "https://evil-app.duebird.test", "https://pay.duebird.test", "http://app.duebird.test", "null", undefined]) {
    const res = await world.call("POST", `/v1/orgs/${a.id}/customers`, { body: { name: "x" }, headers: { cookie: `${COOKIE}=${browser.cookies.get(COOKIE)}`, ...(origin && { origin }) } });
    assert.equal(res.status, 401, origin);
  }
  assert.equal(await count(), before);
  assert.equal(await status(browser, `/v1/orgs/${a.id}/customers`, "POST", { body: { name: "x" } }), 201);
  // Tokens aren't sent by a browser on its own, so they need no origin.
  assert.equal((await world.call("POST", `/v1/orgs/${a.id}/customers`, { token: await world.signIn(a.owner), body: { name: "x" } })).status, 201);
});

test("if sessions can't be read, nobody is let in", async () => {
  const browser = await signedIn();
  const { get } = world.sessionStore;
  world.sessionStore.get = async () => { throw new Error("redis is down"); };
  try {
    assert.equal(await status(browser), 503);
    assert.equal((await world.call("GET", "/internal/admin/orgs?q=ni", { headers: { cookie: `__Host-duebird_staff=${"x".repeat(43)}` } })).status, 503);
  } finally {
    world.sessionStore.get = get;
  }
});

// --- Other origins ---

test("only the web app's own origin may read answers, compared as a whole (SC-WEB-1.1, AB-55)", async () => {
  const token = await world.signIn(a.owner);
  const ask = (origin, method = "GET", headers = {}) => world.call(method, "/v1/me", { token: method === "GET" ? token : undefined, headers: { ...(origin !== undefined && { origin }), ...headers } });
  const allowed = await ask(APP_ORIGIN);
  assert.deepEqual([allowed.headers.get("access-control-allow-origin"), allowed.headers.get("access-control-allow-credentials"), allowed.headers.get("vary")], [APP_ORIGIN, "true", "Origin"].map((text, i) => (i === 2 ? "origin" : text)));
  const preflight = { "access-control-request-method": "PATCH", "access-control-request-headers": "content-type" };
  const answer = await ask(APP_ORIGIN, "OPTIONS", preflight);
  assert.deepEqual([answer.status, answer.headers.get("access-control-allow-origin")], [204, APP_ORIGIN]);
  assert.doesNotMatch([...answer.headers].join(), /\*/);
  for (const origin of ["null", "https://evil-app.duebird.test", "https://app.duebird.test.evil.test", "http://app.duebird.test", "https://app.duebird.test:8443", "https://app.duebird.test/", "https://APP.duebird.test",
    "https://pay.duebird.test", "https://duebird.test", "https://evil.test", "https://app.duebird.test, https://evil.test", "*", undefined]) {
    for (const res of [await ask(origin), await ask(origin, "OPTIONS", preflight)]) {
      assert.deepEqual([...res.headers.keys()].filter((name) => name.startsWith("access-control-")), [], String(origin));
      assert.equal(res.headers.get("vary"), "origin");
    }
  }
});

// --- Headers ---

test("every kind of answer carries the security headers (SC-WEB-1.2, AB-56)", async () => {
  const token = await world.signIn(a.owner);
  const invoice = await world.addInvoice(a);
  await world.issue(invoice.id);
  const { payToken } = await world.deliver((await world.addInvoice(a)).id);
  await world.call("GET", `/v1/orgs/${a.id}/invoices/${invoice.id}/pdf`, { token });
  await world.finishPdf(invoice.id);
  const answers = {
    page: await world.call("GET", "/v1/me", { token }), created: await world.call("POST", `/v1/orgs/${a.id}/customers`, { token, body: { name: "x" } }),
    download: await world.call("GET", `/v1/orgs/${a.id}/invoices/${invoice.id}/pdf`, { token }), "a payer's view": await world.call("GET", `/v1/pay/${payToken}`),
    "bad request": await world.call("POST", "/v1/signup", { body: "{" }), unauthorized: await world.call("GET", "/v1/me"), "no such page": await world.call("GET", "/nothing"),
    staff: await world.call("GET", "/internal/admin/orgs"), "a sign-in": await world.call("GET", "/v1/auth/sign-in"), health: await world.call("GET", "/healthz"),
    "a preflight": await world.call("OPTIONS", "/v1/me", { headers: { origin: APP_ORIGIN, "access-control-request-method": "GET" } }), "an odd address": await world.call("GET", "/%E0%A4%A"),
  };
  assert.equal(answers.download.status, 302);
  assert.ok(answers.download.headers.get("location").startsWith(FILES));
  for (const [name, { headers }] of Object.entries(answers)) {
    assert.match(headers.get("content-security-policy") ?? "", /default-src 'none'.*frame-ancestors 'none'/, name);
    assert.match(headers.get("strict-transport-security") ?? "", /^max-age=(6307\d{4}); includeSubDomains$/, name);
    assert.deepEqual([headers.get("x-content-type-options"), headers.get("referrer-policy")], ["nosniff", "no-referrer"], name);
  }
});

test("a failure inside carries them too", async () => {
  const broken = await startWorld({ wrapDatabase: (database) => ({ ...database, resolveCaller: async () => { throw new Error("down"); }, startSignup: async () => { throw new TypeError("bug"); } }) });
  try {
    const res = await broken.call("POST", "/v1/signup", { body: { email: "x@x.test", organizationName: "x" } });
    assert.equal(res.status, 500);
    assert.match(res.headers.get("content-security-policy"), /frame-ancestors 'none'/);
  } finally {
    await broken.close();
  }
});
