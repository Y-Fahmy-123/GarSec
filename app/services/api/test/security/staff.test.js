// The staff back office. TC-ADM-1.1, 2.1, 2.2, 2.3, 3.1, 3.2, 3.3, TC-ORG-5.1 and 5.2
// (T-STF-03, 04, 06 to 11, 13, 14, AB-10, 52 to 54, 59). TC-ADM-1.2, with a real passkey,
// is in test/e2e/staff.e2e.js, and TC-ADM-1.3 in services/web/test.
import { after, before, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { seconds } from "../support/keycloak.js";
import { memoryStore, STAFF_ID, startWorld } from "../support/world.js";

const REASON = "Ticket 42: invoices don't show";
const MINUTE = 60_000;
let world, a, b, users, clock = 0;
before(async () => {
  world = await startWorld({ now: () => Date.now() + clock });
  ({ a, b } = await world.populate());
  users = { owner: (await world.call("GET", "/v1/me", { token: await world.signIn(a.owner) })).json.user.id, mona: a.members.mona.user.id };
});
beforeEach(async () => {
  clock = 0;
  world.logs.length = 0;
  await world.db.inspect("DELETE FROM audit_events");
});
after(() => world.close());

const events = () => world.db.inspect(`SELECT e.*, o.public_id AS org, u.public_id AS "user" FROM audit_events e
  LEFT JOIN organizations o ON o.id = e.organization_id LEFT JOIN users u ON u.id = e.on_behalf_of ORDER BY e.id`);
const impersonate = (staff, org = a, userId = users.owner, reason = REASON) => staff.go("POST", `/internal/admin/orgs/${org.id}/impersonate`, { body: { userId, reason } });
async function viewing(org, userId) {
  const staff = await world.staffBrowser();
  const res = await impersonate(staff, org, userId);
  assert.equal(res.status, 200, res.text);
  return staff;
}
const ROUTES = () => [["GET", "/internal/admin/orgs?q=nile"], ["GET", `/internal/admin/orgs/${a.id}`], ["POST", `/internal/admin/orgs/${a.id}/impersonate`],
  ["DELETE", "/internal/admin/impersonation"], ["GET", "/internal/admin/jobs"], ["POST", "/internal/admin/logout"], ["GET", "/internal/admin"], ["GET", "/internal/admin/anything"]];

// --- Who gets in ---

test("no staff route opens without a staff session, whatever else someone has (SC-ADM-1.1, AB-52)", async () => {
  const member = world.browser();
  await member.signIn("/v1/auth/sign-in", world.signIn(a.owner, { mfaAge: 1 }));
  assert.equal((await member.go("GET", "/v1/me")).status, 200); // control: a good session, for members
  await world.enableSso(b.id, b.owner, "books.test");
  const staff = await world.staffBrowser();
  const id = staff.cookies.get("__Host-duebird_staff");
  const bearer = async (token) => ({ headers: { authorization: `Bearer ${await token}` } });
  const callers = {
    nothing: {}, "a member's token": await bearer(world.signIn(a.owner, { mfaAge: 1 })), "a token from a provider": await bearer(world.signInThrough(b.id, "mona@books.test")),
    "a staff token without a session": await bearer(world.staffToken()), "an API token": await bearer(world.keycloak.sign({ claims: { iss: "https://api.duebird.test", scope: "invoices:read" } })),
    "a member's cookie": { headers: { cookie: `__Host-duebird_session=${member.cookies.get("__Host-duebird_session")}` } },
    "a member's session in the staff cookie": { headers: { cookie: `__Host-duebird_staff=${member.cookies.get("__Host-duebird_session")}` } },
    "the staff cookie under another name": { headers: { cookie: `duebird_staff=${id}` } }, "two staff cookies": { headers: { cookie: `__Host-duebird_staff=${"x".repeat(43)}; __Host-duebird_staff=${id}` } },
    "a made-up session": { headers: { cookie: `__Host-duebird_staff=${"x".repeat(43)}` } }, "a header that claims it": { headers: { "x-staff": "true", "x-forwarded-for": "10.0.0.1", "x-real-ip": "127.0.0.1" } },
  };
  for (const [name, options] of Object.entries(callers)) {
    for (const [method, path] of ROUTES()) {
      const res = await world.call(method, path, { ...options, headers: { origin: "https://app.duebird.test", ...options.headers } });
      assert.deepEqual([res.status, res.json.code], [401, "unauthorized"], `${name}: ${method} ${path}`);
    }
  }
  assert.deepEqual(await events(), []);
  assert.equal((await staff.go("GET", "/internal/admin/orgs?q=nile")).status, 200); // control
});

test("a sign-in counts only from the staff realm, with a passkey and an address of ours (SC-ADM-1.1, SC-ADM-1.2)", async () => {
  const refused = {
    "a password": world.staffToken({ acr: "password" }), "a code": world.staffToken({ acr: "mfa" }), "no level": world.staffToken({ acr: undefined }), "level 1": world.staffToken({ acr: "1" }),
    "another domain": world.staffToken({ email: "sara@nile.test" }), "a domain that only ends like ours": world.staffToken({ email: "sara@notduebird.test" }), "no address": world.staffToken({ email: null }),
    "the members' audience": world.staffToken({ aud: "duebird-api" }), "an ID token": world.staffToken({ typ: "ID" }), "expired": world.staffToken({}, { expiresAt: seconds(-1) }),
    "the members' realm": world.keycloak.sign({ claims: { sub: STAFF_ID, aud: "duebird-admin", email: "sara@duebird.test", acr: "passkey" } }),
    "the members' realm, signed as if it were ours": world.keycloak.sign({ claims: { iss: world.keycloak.config.staff.issuer, sub: STAFF_ID, aud: "duebird-admin", email: "sara@duebird.test", acr: "passkey" } }),
  };
  for (const [name, token] of Object.entries(refused)) {
    const browser = world.browser();
    const res = await browser.signIn("/internal/staff/sign-in", token);
    assert.deepEqual([res.status, res.headers.get("location")], [302, "https://app.duebird.test/staff?signin=failed"], name);
    assert.equal(browser.cookies.size, 0, name);
  }
  assert.equal((await world.staffBrowser()).cookies.size, 1); // control
});

test("Keycloak is asked for a passkey, at the staff realm", async () => {
  const { headers } = await world.call("GET", "/internal/staff/sign-in");
  const { pathname, searchParams } = new URL(headers.get("location"));
  assert.equal(pathname, "/realms/duebird-staff/protocol/openid-connect/auth");
  assert.deepEqual([searchParams.get("acr_values"), searchParams.get("client_id"), searchParams.get("redirect_uri")], ["passkey", "duebird-admin", "https://api.duebird.test/internal/staff/callback"]);
});

test("a staff session is no use on members' routes", async () => {
  const staff = await world.staffBrowser();
  for (const path of ["/v1/me", `/v1/orgs/${a.id}`, `/v1/orgs/${a.id}/invoices`]) assert.equal((await staff.go("GET", path)).status, 401, path);
  assert.equal((await world.call("GET", "/v1/me", { token: await world.staffToken() })).status, 401);
});

test("staff sessions end after 30 minutes without use and after 8 hours (SC-AUTH-3.3)", async () => {
  const alive = async (staff) => (await staff.go("GET", "/internal/admin/orgs?q=nile")).status === 200;
  const [idle, busy] = [await world.staffBrowser(), await world.staffBrowser()];
  clock = 29 * MINUTE;
  assert.ok(await alive(idle));
  clock = 60 * MINUTE;
  assert.ok(!await alive(idle)); // 31 minutes after the last use
  clock = 0;
  for (; clock < 8 * 60 * MINUTE; clock += 25 * MINUTE) assert.ok(await alive(busy), `${clock / MINUTE} minutes`);
  clock = 8 * 60 * MINUTE + 1;
  assert.ok(!await alive(busy));
});

// --- Looking ---

test("staff find organizations by name or ID, never by person, and every search is recorded", async () => {
  const staff = await world.staffBrowser();
  const search = (q) => staff.go("GET", `/internal/admin/orgs?q=${encodeURIComponent(q)}`);
  assert.deepEqual((await search("nile")).json.map(({ id }) => id), [a.id]);
  assert.deepEqual((await search(b.id)).json.map(({ id }) => id), [b.id]);
  for (const q of [a.owner, "mona", "%%", "__", "' OR 1=1"]) assert.deepEqual((await search(q)).json, [], q);
  for (const q of ["", "n", "  n "]) assert.equal((await search(q)).status, 400);
  assert.equal((await staff.go("GET", "/internal/admin/orgs")).status, 400);
  const recorded = await events();
  assert.deepEqual(recorded.map(({ event, target }) => [event, target]).slice(0, 2), [["admin.org_search", "nile"], ["admin.org_search", b.id]]);
  assert.ok(recorded.every((entry) => entry.staff_id === STAFF_ID && entry.staff_name === "Sara Staff" && entry.organization_id === null));
  assert.ok(!JSON.stringify(world.logs).includes(a.owner)); // what was typed isn't logged
});

test("an organization's page names its people without their addresses, and the visit is recorded", async () => {
  const staff = await world.staffBrowser();
  const { json, text } = await staff.go("GET", `/internal/admin/orgs/${a.id}`);
  assert.deepEqual([json.id, json.name], [a.id, "Nile Design"]);
  assert.ok(json.users.some(({ id, role }) => id === users.owner && role === "owner"));
  assert.ok(!text.includes("@"));
  const [visit] = await events();
  assert.deepEqual([visit.event, visit.org, visit.staff_id, visit.on_behalf_of], ["admin.org_viewed", a.id, STAFF_ID, null]);
  assert.equal((await staff.go("GET", `/internal/admin/orgs/${randomUUID()}`)).status, 404);
});

test("without a record there is nothing to see (T-STF-13)", async () => {
  const [staff, inside] = [await world.staffBrowser(), await viewing()];
  await world.db.inspect("ALTER TABLE audit_events ADD CONSTRAINT broken CHECK (false) NOT VALID");
  try {
    for (const [who, path] of [[staff, "/internal/admin/orgs?q=nile"], [staff, `/internal/admin/orgs/${a.id}`], [staff, "/internal/admin/jobs"], [inside, `/v1/orgs/${a.id}/invoices`], [inside, "/v1/me"]]) {
      const res = await who.go("GET", path);
      assert.ok([500, 503].includes(res.status), path);
      assert.doesNotMatch(res.text, /Nile|INV-/);
    }
    assert.ok([500, 503].includes((await impersonate(staff)).status));
    assert.equal((await staff.go("GET", "/v1/me")).status, 401);
  } finally {
    await world.db.inspect("ALTER TABLE audit_events DROP CONSTRAINT broken");
  }
});

test("more than 30 organizations in an hour raises an alert, and doesn't stop anyone (ADR-008)", async () => {
  const counted = await startWorld({ rateLimitStore: memoryStore() });
  try {
    const { json: { id } } = await counted.signUp({ email: "owner@nile.test", organizationName: "Nile" });
    const staff = await counted.staffBrowser();
    for (let i = 0; i < 31; i += 1) {
      assert.equal(counted.logs.some(({ event }) => event === "admin.unusual_volume"), false);
      assert.equal((await staff.go("GET", `/internal/admin/orgs/${id}`)).status, 200);
    }
    assert.ok(counted.logs.some(({ event, alert, staff: who }) => event === "admin.unusual_volume" && alert && who === STAFF_ID));
  } finally {
    await counted.close();
  }
});

// --- Impersonation ---

test("a reason is needed, and every page is recorded with it, the staff member and the user (SC-ADM-2.2, SC-ORG-5.2)", async () => {
  const staff = await world.staffBrowser();
  for (const body of [{ userId: users.owner }, { userId: users.owner, reason: "" }, { userId: users.owner, reason: "too short" }, { userId: users.owner, reason: "x".repeat(501) }, { userId: "x", reason: REASON }, { reason: REASON },
    { userId: users.owner, reason: REASON, minutes: 600 }]) {
    assert.equal((await staff.go("POST", `/internal/admin/orgs/${a.id}/impersonate`, { body })).status, 400);
  }
  assert.deepEqual(await events(), []);
  const { json } = await impersonate(staff);
  const minutes = (new Date(json.expiresAt) - Date.now()) / MINUTE;
  assert.ok(minutes > 29 && minutes <= 30);
  const invoice = await world.addInvoice(a);
  for (const path of [`/v1/orgs/${a.id}`, `/v1/orgs/${a.id}/invoices/${invoice.id}`, "/v1/me"]) assert.equal((await staff.go("GET", path)).status, 200, path);
  assert.equal((await staff.go("DELETE", "/internal/admin/impersonation")).status, 204);
  const recorded = await events();
  assert.deepEqual(recorded.map(({ event, target }) => [event, target]), [
    ["admin.impersonation_started", null], ["admin.viewed_as_user", "getOrg"], ["admin.viewed_as_user", `getInvoice ${invoice.id}`], ["admin.viewed_as_user", "getMe"], ["admin.impersonation_ended", null]]);
  for (const entry of recorded) assert.deepEqual([entry.staff_id, entry.user, entry.reason, entry.org], [STAFF_ID, users.owner, REASON, a.id]);
  // The owner reads the same, and where staff sat isn't part of it.
  const { json: seen, text } = await world.call("GET", `/v1/orgs/${a.id}/audit-events`, { token: await world.signIn(a.owner) });
  assert.deepEqual(seen.map(({ event }) => event), recorded.map(({ event }) => event).reverse());
  assert.deepEqual([seen[1].actor, seen[1].onBehalfOf.id, seen[1].reason], [{ id: STAFF_ID, displayName: "Sara Staff (Duebird staff)" }, users.owner, REASON]);
  assert.ok(!text.includes("127.0.0.1") && !text.includes("sara@"));
  assert.deepEqual((await world.call("GET", `/v1/orgs/${b.id}/audit-events`, { token: await world.signIn(b.owner) })).json, []);
});

test("nothing can be changed, on any route there is, and each attempt is recorded (SC-ADM-2.1, AB-53)", async () => {
  const staff = await viewing();
  const tables = ["organizations", "memberships", "invites", "customers", "invoices", "refunds", "credit_notes", "attachments", "webhook_endpoints", "reminder_settings", "invoice_sends", "sso_configs"];
  const snapshot = async () => JSON.stringify(await Promise.all(tables.map((table) => world.db.inspect(`SELECT * FROM ${table} ORDER BY 1`))));
  const invoice = await world.addInvoice(a);
  const before = await snapshot();
  const routes = world.app._router.stack.filter((layer) => layer.route?.path.startsWith("/v1/orgs/") || layer.route?.path === "/v1/invites/accept")
    .flatMap(({ route }) => Object.keys(route.methods).map((method) => [method.toUpperCase(), route.path])).filter(([method]) => method !== "GET");
  assert.ok(routes.length >= 22);
  for (const [method, route] of routes) {
    const path = route.replace(":orgId", a.id).replace(/:invoiceId/, invoice.id).replace(/:\w+/g, randomUUID());
    const res = await staff.go(method, path, { body: {}, headers: { "idempotency-key": randomUUID() } });
    assert.deepEqual([res.status, res.json.code], [404, "not_found"], `${method} ${route}`);
  }
  assert.equal(await snapshot(), before);
  assert.equal((await events()).filter(({ event }) => event === "admin.change_refused").length, routes.length);
});

test("it opens the one organization, not the person's others (SC-ADM-2.3, AB-59)", async () => {
  const staff = await viewing(a, users.mona); // she works for both
  assert.equal((await staff.go("GET", `/v1/orgs/${a.id}/invoices`)).status, 200);
  for (const path of ["", "/invoices", "/members"]) assert.equal((await staff.go("GET", `/v1/orgs/${b.id}${path}`)).status, 404, path);
  assert.deepEqual((await staff.go("GET", "/v1/me")).json.memberships.map(({ orgId }) => orgId), [a.id]);
  // With her role there, not with an owner's.
  assert.equal((await staff.go("GET", `/v1/orgs/${a.id}/audit-events`)).status, 404);
});

test("only a member of that organization can be chosen, and never staff (SC-ADM-2.3)", async () => {
  const staff = await world.staffBrowser();
  const { user } = await world.join(a.id, a.owner, "tamer@duebird.test", "viewer"); // staff with a customer account
  const outsider = (await world.call("GET", "/v1/me", { token: await world.signIn(b.owner) })).json.user.id;
  for (const target of [user.id, outsider, STAFF_ID, randomUUID()]) {
    assert.equal((await impersonate(staff, a, target)).status, 404);
    assert.equal((await staff.go("GET", "/v1/me")).status, 401);
  }
  assert.equal((await events()).length, 0);
  assert.ok(world.logs.some(({ event, reason }) => event === "admin.impersonation_refused" && reason === "staff_account"));
});

test("it ends after 30 minutes, however busy, and at once when it's ended or the person leaves", async () => {
  const works = async (staff) => (await staff.go("GET", `/v1/orgs/${a.id}`)).status === 200;
  const staff = await viewing();
  clock = 20 * MINUTE;
  assert.ok(await works(staff));
  clock = 30 * MINUTE;
  assert.ok(!await works(staff));
  assert.equal((await staff.go("GET", "/internal/admin/orgs?q=nile")).status, 200); // staff all the same
  assert.equal((await impersonate(staff)).status, 200); // and can begin another

  assert.equal((await impersonate(staff)).json.code, "already_impersonating");
  assert.equal((await staff.go("DELETE", "/internal/admin/impersonation")).status, 204);
  assert.ok(!await works(staff));
  assert.equal((await staff.go("DELETE", "/internal/admin/impersonation")).status, 404);

  clock = 0;
  const member = await world.join(a.id, a.owner, "leaver@nile.test", "viewer");
  const other = await viewing(a, member.user.id);
  assert.ok(await works(other));
  await world.call("DELETE", `/v1/orgs/${a.id}/members/${member.id}`, { token: await world.signIn(a.owner) });
  assert.equal((await other.go("GET", `/v1/orgs/${a.id}`)).status, 401);
});

test("the session gets a new ID when it starts and when it ends, and the old one is dead (SC-AUTH-3.4, T-STF-09)", async () => {
  const staff = await world.staffBrowser();
  const id = () => staff.cookies.get("__Host-duebird_staff");
  const ids = [id()];
  await impersonate(staff);
  ids.push(id());
  await staff.go("DELETE", "/internal/admin/impersonation");
  ids.push(id());
  assert.equal(new Set(ids).size, 3);
  for (const old of ids.slice(0, 2)) {
    assert.equal((await world.call("GET", "/internal/admin/orgs?q=nile", { headers: { cookie: `__Host-duebird_staff=${old}` } })).status, 401);
    assert.equal((await world.call("GET", `/v1/orgs/${a.id}`, { headers: { cookie: `__Host-duebird_staff=${old}` } })).status, 401);
  }
});

test("signing out ends the view and the session, here and at Keycloak", async () => {
  const staff = await viewing();
  const id = staff.cookies.get("__Host-duebird_staff");
  world.keycloak.ended.length = 0;
  assert.equal((await staff.go("POST", "/internal/admin/logout")).status, 204);
  assert.equal(staff.cookies.size, 0);
  assert.equal(world.keycloak.ended.length, 1);
  assert.equal((await world.call("GET", `/v1/orgs/${a.id}`, { headers: { cookie: `__Host-duebird_staff=${id}` } })).status, 401);
  assert.equal((await events()).at(-1).event, "admin.impersonation_ended");
});

test("a view never adds to what a member's own session in the same browser may do", async () => {
  const both = world.browser();
  await both.signIn("/v1/auth/sign-in", world.signIn(a.owner, { mfaAge: 1 }));
  await both.signIn("/internal/staff/sign-in", world.staffToken());
  assert.equal((await both.go("POST", `/v1/orgs/${a.id}/customers`, { body: { name: "As owner" } })).status, 201); // not viewing yet
  await impersonate(both);
  assert.equal((await both.go("POST", `/v1/orgs/${a.id}/customers`, { body: { name: "As staff" } })).status, 404);
});

test("another site can't make a staff browser change anything", async () => {
  const staff = await world.staffBrowser();
  for (const origin of ["https://evil.test", "https://evil-app.duebird.test", "null", ""]) {
    for (const [method, path] of [["POST", `/internal/admin/orgs/${a.id}/impersonate`], ["POST", "/internal/admin/logout"]]) {
      assert.equal((await staff.go(method, path, { headers: { origin }, body: method === "POST" && path.endsWith("impersonate") ? { userId: users.owner, reason: REASON } : undefined })).status, 401, origin);
    }
  }
  assert.equal((await impersonate(staff)).status, 200); // control: still signed in
});

// --- The record ---

test("the API's role can add to the audit log and read it, but not change or delete it (SC-ORG-5.1, AB-09)", async () => {
  await viewing();
  const [{ id }] = await world.db.inspect("SELECT id FROM organizations WHERE public_id = $1", [a.id]);
  for (const role of ["duebird_api", "duebird_worker", "duebird_payments", "duebird_recon"]) {
    for (const text of ["UPDATE audit_events SET reason = 'nothing to see'", "DELETE FROM audit_events", "TRUNCATE audit_events", "INSERT INTO audit_events (organization_id, at) VALUES (1, now() - interval '1 year')",
      ...(role === "duebird_api" ? [] : ["SELECT * FROM audit_events", "SELECT * FROM staff_list_jobs(gen_random_uuid(), 'x', 'x', gen_random_uuid())", "SELECT * FROM staff_search_organizations('x', gen_random_uuid(), 'x', 'x', gen_random_uuid())"])]) {
      const client = await world.db.poolFor(role).connect();
      try {
        await client.query("BEGIN");
        await client.query("SELECT set_config('app.current_org', $1, true)", [String(id)]);
        await assert.rejects(client.query(text, []), /permission denied/, `${role}: ${text}`);
      } finally {
        await client.query("ROLLBACK");
        client.release();
      }
    }
  }
  assert.equal((await events()).length, 1);
});

test("owners page through the log, newest first", async () => {
  const staff = await world.staffBrowser();
  for (let i = 0; i < 3; i += 1) await staff.go("GET", `/internal/admin/orgs/${a.id}`);
  await staff.go("GET", `/internal/admin/orgs/${b.id}`);
  const list = async (query, org = a) => (await world.call("GET", `/v1/orgs/${org.id}/audit-events${query}`, { token: await world.signIn(org.owner) }));
  const all = (await list("")).json;
  assert.equal(all.length, 3);
  assert.deepEqual((await list("?limit=1")).json, [all[0]]);
  assert.deepEqual((await list(`?cursor=${all[0].id}`)).json, all.slice(1));
  assert.equal((await list(`?cursor=${(await list("", b)).json[0].id}`)).status, 400);
});

// --- Jobs ---

test("the list of jobs shows IDs, states and kinds of errors, and nothing that a job is about (SC-ADM-3.2, 3.3, AB-54)", async () => {
  const customer = await world.addCustomer(a, { email: "private@payer.test", phone: "+201234567890", name: "Private Person" });
  const invoice = await world.addInvoice(a, { customerId: customer.id });
  await world.call("POST", `/v1/orgs/${a.id}/invoices/${invoice.id}/send`, { token: await world.signIn(a.owner) });
  const sent = await world.addInvoice(a);
  await world.deliver(sent.id); // finished
  await world.db.inspect("UPDATE invoice_sends SET status = 'failed', error = 'email_refused', attempts = 3, finished_at = now() WHERE recipient = 'private@payer.test'");
  const staff = await world.staffBrowser();
  const { json, text } = await staff.go("GET", "/internal/admin/jobs");
  const [{ public_id: id }] = await world.db.inspect("SELECT public_id FROM invoice_sends WHERE recipient = 'private@payer.test'");
  assert.deepEqual(json.map((job) => ({ ...job, requestedAt: null })), [{ job: "send_invoice", id, status: "failed", attempts: 3, error: "email_refused", requestedAt: null }]);
  for (const secret of ["private", "Private", "+2012", invoice.id, a.id, invoice.number]) assert.ok(!text.includes(secret), secret);
  assert.equal((await events()).at(-1).event, "admin.jobs_viewed");
});

test("nothing under /internal can start, stop or change a job (SC-ADM-3.3)", async () => {
  const served = world.app._router.stack.filter((layer) => layer.route?.path.startsWith("/internal")).flatMap(({ route }) => Object.keys(route.methods).map((method) => `${method} ${route.path}`));
  assert.deepEqual(served.filter((route) => !route.startsWith("get ")).sort(),
    ["delete /internal/admin/impersonation", "post /internal/admin/logout", "post /internal/admin/orgs/:orgId/impersonate"]);
  const jobs = world.jobs.length;
  const staff = await world.staffBrowser();
  for (const method of ["POST", "PUT", "PATCH", "DELETE"]) assert.equal((await staff.go(method, "/internal/admin/jobs", { body: {} })).status, 404);
  assert.equal(world.jobs.length, jobs);
});
