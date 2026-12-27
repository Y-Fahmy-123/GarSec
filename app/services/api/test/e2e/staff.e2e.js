// Sprint 8 with every service real: staff who sign in with a passkey, members with a
// session cookie, and the edge in front. TC-ADM-1.1 to 1.3, TC-ADM-2.1 to 2.3, TC-AUTH-3.1,
// TC-WEB-1.2 (T-STF-01, 02, 04, 07, 08). app/compose.yaml only.
import { before, test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { createBrowser, createUserWithApp, titleOf } from "../support/browser.js";
import { address, admin, API, APP, createUser, findUser, inService, mailed, password, sql, unique } from "../support/environment.js";
import { createPasskey } from "../support/passkey.js";

const REASON = "Ticket 42: invoices don't show";
const owner = { email: `boss-${unique}@example.test`, password: password() };
const sara = `sara-${unique}@duebird.test`;
const passkey = createPasskey();
let org, other, user, app;

// Through the edge, by host name and door, with the path exactly as given.
const edge = (host, path, { port = 5173, headers } = {}) => new Promise((resolve, reject) => {
  http.get({ host: "127.0.0.1", port, path, headers: { host: `${host}:${port}`, ...headers } }, (res) => {
    res.resume();
    res.on("end", () => resolve({ status: res.statusCode, headers: res.headers }));
  }).on("error", reject);
});

// A new colleague: an administrator makes the account, and the link in the email leads to
// setting up a passkey, and to nothing else.
async function hire(email, key, realm = "duebird-staff") {
  const { location } = await admin("POST", `/${realm}/users`, { username: email, email, firstName: "Sara", lastName: "Staff", enabled: true, emailVerified: true });
  await admin("PUT", `${location.split("/realms")[1]}/execute-actions-email?lifespan=3600`, ["webauthn-register-passwordless"]);
  const browser = createBrowser();
  let page = await browser.open(await mailed(email, /https?:\/\/\S+action-token\S+/));
  const proceed = /<a[^>]*href="([^"]*action-token[^"]*)"/.exec(page.page);
  if (proceed) page = await browser.open(new URL(proceed[1].replaceAll("&amp;", "&"), page.url).href);
  assert.equal(titleOf(page.page), "Passkey Registration");
  await browser.submit(page, key.register(page));
}
async function staffSignIn(answer = (page) => passkey.answer(page)) {
  const browser = createBrowser();
  const page = await browser.open(`${API}/internal/staff/sign-in`);
  return { browser, page, end: await browser.submit(page, answer(page)) };
}
const refused = ({ browser, end }, what) => {
  assert.ok(!end.url.startsWith(APP) || end.url.endsWith("signin=failed"), what);
  assert.equal(browser.cookie("__Host-duebird_staff"), undefined, what);
};

before(async () => {
  app = await createUserWithApp(owner);
  const { id: subject } = await findUser("duebird", owner.email);
  [org, other] = ["Nile", "Delta"].map((name) => sql(`INSERT INTO organizations (name) VALUES ('${name} ${unique}') RETURNING public_id`).split("\n")[0]);
  user = sql(`INSERT INTO users (keycloak_subject, email, display_name) VALUES ('${subject}', '${owner.email}', 'Boss') RETURNING public_id`).split("\n")[0];
  sql(`INSERT INTO memberships (organization_id, user_id, role) SELECT o.id, u.id, 'owner' FROM organizations o, users u WHERE o.public_id IN ('${org}', '${other}') AND u.public_id = '${user}'`);
  await hire(sara, passkey);
});

test("staff sign in with a passkey, and there is nothing else to try (SC-ADM-1.2)", async () => {
  const { browser, page, end } = await staffSignIn();
  assert.equal(end.url, `${APP}/staff`);
  assert.equal((await browser.call("GET", `/internal/admin/orgs?q=${unique}`)).json.length, 2);
  assert.doesNotMatch(page.page, /type="password"|name="username"|name="otp"|reset-credentials|registration|try-another-way/i);
});

test("a passkey that signed for another address, for another person's key or without its owner is refused (T-STF-01)", async () => {
  refused(await staffSignIn((page) => passkey.answer(page, { origin: "https://auth.duebird.test.evil.test" })), "a fake sign-in page");
  refused(await staffSignIn((page) => passkey.answer(page, { verified: false })), "a stolen key without its PIN");
  const stranger = createPasskey();
  refused(await staffSignIn((page) => ({ ...stranger.answer(page), userHandle: passkey.answer(page).userHandle })), "a stranger's key");
  // An answer that was used can't be used again.
  const [first, second] = [createBrowser(), createBrowser()];
  const page = await first.open(`${API}/internal/staff/sign-in`);
  const answer = passkey.answer(page);
  assert.equal((await first.submit(page, answer)).url, `${APP}/staff`);
  const again = await second.open(`${API}/internal/staff/sign-in`);
  refused({ browser: second, end: await second.submit(again, answer) }, "a repeated answer");
});

test("a password and a code don't make anyone staff, even with an account in the staff realm (SC-ADM-1.2)", async () => {
  const email = `tamer-${unique}@duebird.test`;
  const secret = password();
  await createUser("duebird-staff", { email, password: secret, firstName: "T", lastName: "S" });
  refused(await staffSignIn(() => ({ username: email, password: secret })), "a password");
  const direct = await fetch(`${process.env.E2E_AUTH_URL ?? `http://localhost:${process.env.KEYCLOAK_PORT}`}/realms/duebird-staff/protocol/openid-connect/token`, {
    method: "POST", body: new URLSearchParams({ grant_type: "password", client_id: "duebird-admin", client_secret: process.env.KEYCLOAK_STAFF_CLIENT_SECRET, username: email, password: secret, scope: "openid" }) });
  assert.ok([400, 401].includes(direct.status));
  // A customer's own session, with MFA, isn't staff's either (SC-ADM-1.1).
  const { browser } = await memberSignIn();
  for (const path of [`/internal/admin/orgs?q=${unique}`, `/internal/admin/orgs/${org}`, "/internal/admin/jobs"]) assert.equal((await browser.call("GET", path)).status, 401, path);
});

async function memberSignIn() {
  const browser = createBrowser();
  let result = await browser.submit(await browser.open(`${API}/v1/auth/sign-in`), { username: owner.email, password: owner.password });
  if (!result.url.startsWith(APP)) result = await browser.submit(result, { otp: await app() });
  return { browser, result };
}

test("a member signs in and out with a browser, and the old cookie is dead (SC-AUTH-3.1)", async () => {
  const { browser, result } = await memberSignIn();
  assert.equal(result.url, `${APP}/`);
  assert.equal((await browser.call("GET", "/v1/me")).json.email, owner.email);
  const cookie = `__Host-duebird_session=${browser.cookie("__Host-duebird_session")}`;
  assert.equal((await browser.call("POST", "/v1/auth/logout")).status, 204);
  assert.equal((await fetch(`${API}/v1/me`, { headers: { cookie, "x-forwarded-for": address() } })).status, 401);
  // Gone at Keycloak too: it asks for the password again.
  assert.match((await browser.open(`${API}/v1/auth/sign-in`)).page, /type="password"/);
});

test("staff see one organization as its owner, change nothing, and the owner can read it all (SC-ADM-2.1 to 2.3)", async () => {
  const { browser } = await staffSignIn();
  const { json: { users } } = await browser.call("GET", `/internal/admin/orgs/${org}`);
  assert.deepEqual(users.map(({ id }) => id), [user]);
  assert.equal((await browser.call("POST", `/internal/admin/orgs/${org}/impersonate`, { userId: user, reason: REASON })).status, 200);
  assert.equal((await browser.call("GET", `/v1/orgs/${org}/invoices`)).status, 200);
  assert.equal((await browser.call("GET", `/v1/orgs/${other}/invoices`)).status, 404);
  assert.equal((await browser.call("POST", `/v1/orgs/${org}/customers`, { name: "By staff" })).status, 404);
  assert.equal(sql(`SELECT count(*) FROM customers c JOIN organizations o ON o.id = c.organization_id WHERE o.public_id = '${org}'`), "0");
  assert.equal((await browser.call("POST", "/internal/admin/logout")).status, 204);
  const member = (await memberSignIn()).browser;
  const { json } = await member.call("GET", `/v1/orgs/${org}/audit-events`);
  assert.deepEqual(json.map(({ event }) => event), ["admin.impersonation_ended", "admin.change_refused", "admin.viewed_as_user", "admin.impersonation_started", "admin.org_viewed"]);
  assert.ok(json.slice(0, 4).every(({ actor, onBehalfOf, reason }) => actor.displayName === "Sara Staff (Duebird staff)" && onBehalfOf.id === user && reason === REASON));
});

test("someone with a staff address can't be impersonated, and a staff account can't be a target (SC-ADM-2.3)", async () => {
  const id = sql(`WITH u AS (INSERT INTO users (email, display_name) VALUES ('${sara}', 'Sara') RETURNING id, public_id),
    m AS (INSERT INTO memberships (organization_id, user_id, role) SELECT o.id, u.id, 'viewer' FROM organizations o, u WHERE o.public_id = '${other}') SELECT public_id FROM u`).split("\n")[0];
  const { browser } = await staffSignIn();
  assert.equal((await browser.call("POST", `/internal/admin/orgs/${other}/impersonate`, { userId: id, reason: REASON })).status, 404);
});

test("from outside, neither the back office nor Keycloak's console exists (SC-ADM-1.3)", async () => {
  const [cookie] = [`__Host-duebird_staff=${(await staffSignIn()).browser.cookie("__Host-duebird_staff")}`];
  for (const [host, path] of [["api.localhost", "/internal/admin/jobs"], ["api.localhost", "/internal/staff/sign-in"], ["localhost", "/staff"], ["auth.localhost", "/admin/master/console/"], ["auth.localhost", "/realms/master"],
    ["auth.localhost", "/realms/duebird/account"], ["auth.localhost", "/realms/duebird-staff/protocol/openid-connect/auth"]]) {
    assert.equal((await edge(host, path, { headers: { cookie } })).status, 404, host + path);
    assert.notEqual((await edge(host, path, { port: 5174, headers: { cookie } })).status, 404, `control, the staff door: ${host}${path}`);
  }
  assert.equal((await edge("api.localhost", "/internal/admin/jobs", { port: 5174 })).status, 401); // the door alone isn't enough
  assert.equal((await edge("auth.localhost", "/realms/duebird/protocol/openid-connect/certs")).status, 200);
});

test("pages and answers carry the security headers, through the edge and at the API itself (SC-WEB-1.2)", async () => {
  for (const [host, path] of [["localhost", "/"], ["pay.localhost", "/pay"], ["pay.localhost", `/v1/pay/${"x".repeat(43)}`], ["api.localhost", "/v1/me"], ["api.localhost", "/nothing"], ["files.localhost", "/duebird/x"],
    ["auth.localhost", `/realms/duebird/protocol/openid-connect/auth?client_id=duebird-web`]]) {
    const { headers } = await edge(host, path);
    assert.match(headers["strict-transport-security"], /max-age=63072000/, host + path);
    assert.deepEqual([headers["x-content-type-options"], headers["referrer-policy"]], ["nosniff", "no-referrer"], host + path);
    if (host !== "files.localhost") assert.match(headers["content-security-policy"], /frame-ancestors 'none'/, host + path);
  }
});

test("in Redis, the API reaches counters and sessions and nothing else", () => {
  const run = (...command) => inService("redis", "sh", "-c", `REDISCLI_AUTH=$REDIS_PASSWORD redis-cli --user duebird_api ${command.join(" ")} 2>&1`);
  assert.match(run("GET", "session:x"), /^$|nil/);
  for (const command of [["KEYS", "'*'"], ["SCAN", "0"], ["GET", "other"], ["FLUSHALL"], ["CONFIG", "GET", "'*'"], ["RANDOMKEY"], ["DUMP", "session:x"]]) assert.match(run(...command), /NOPERM/, command.join(" "));
});
