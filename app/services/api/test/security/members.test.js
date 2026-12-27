// Memberships, roles and invites. TC-ORG-2.1, TC-ORG-3.1 to 3.3, TC-ORG-4.1,
// TC-AUTH-3.5 (T-TEN-08, T-IDN-19).
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { seconds } from "../support/keycloak.js";
import { startWorld } from "../support/world.js";

let world, a, b;
before(async () => {
  world = await startWorld();
  ({ a, b } = await world.populate());
});
after(() => world.close());

const me = async (token) => world.call("GET", "/v1/me", { token });
const accept = async (token, inviteToken) => world.call("POST", "/v1/invites/accept", { token, body: { token: inviteToken } });
const memberships = (email) => world.db.inspect(
  "SELECT o.name, m.role, m.status FROM memberships m JOIN users u ON u.id = m.user_id JOIN organizations o ON o.id = m.organization_id WHERE u.email = $1 ORDER BY o.id", [email]);
const memberPath = (org, member) => `/v1/orgs/${org.id}/members/${member.id}`;

test("one person, two organizations, a role in each (TC-ORG-4.1)", async () => {
  await world.db.inspect("UPDATE memberships m SET role = 'owner' FROM users u, organizations o WHERE u.id = m.user_id AND o.id = m.organization_id AND u.email = 'mona@books.test' AND o.name = 'Delta Foods'");
  const token = await world.signIn("mona@books.test");
  assert.deepEqual((await me(token)).json.memberships.map(({ orgId, role }) => [orgId, role]), [[a.id, "accountant"], [b.id, "owner"]]);
  const answers = await Promise.all(Array.from({ length: 10 }, (_, i) => world.call("GET", `/v1/orgs/${[a, b][i % 2].id}/sso`, { token })));
  answers.forEach(({ status }, i) => assert.equal(status, i % 2 ? 200 : 404));
  await world.db.inspect("UPDATE memberships SET role = 'accountant' WHERE public_id = $1", [b.members.mona.id]);
  assert.equal((await world.call("GET", `/v1/orgs/${b.id}/sso`, { token })).status, 404); // the role isn't remembered
});

test("an invite works once, for the invited person only, for 7 days (TC-ORG-2.1)", async () => {
  const { res, token } = await world.invite(a.id, a.owner, "new@x.test", "viewer");
  assert.ok(new Date(res.json.expiresAt) - Date.now() > 6.99 * 86_400_000 && new Date(res.json.expiresAt) - Date.now() <= 7 * 86_400_000);
  const refusals = [
    await accept(await world.signIn(b.owner), token), // someone else, who has the link
    await accept(await world.signIn("new@x.test"), "x".repeat(43)),
  ];
  const joined = await accept(await world.signIn("new@x.test"), token);
  assert.deepEqual([joined.status, joined.json.role, joined.json.email], [200, "viewer", "new@x.test"]);
  refusals.push(await accept(await world.signIn("new@x.test"), token));

  const late = await world.invite(a.id, a.owner, "late@x.test", "viewer");
  await world.db.inspect("UPDATE invites SET expires_at = now() - interval '1 second' WHERE email = 'late@x.test'");
  refusals.push(await accept(await world.signIn("late@x.test"), late.token));
  for (const { status, json } of refusals) assert.deepEqual([status, json.code, json.message], [404, "not_found", "Not found."]);
  assert.deepEqual(await memberships("late@x.test"), []);
  assert.equal((await accept(undefined, token)).status, 401);
});

test("two accepts at the same time add one membership", async () => {
  const { token } = await world.invite(a.id, a.owner, "twice@x.test", "viewer");
  const session = await world.signIn("twice@x.test");
  const answers = await Promise.all([accept(session, token), accept(session, token)]);
  assert.deepEqual(answers.map(({ status }) => status).sort(), [200, 404]);
  assert.equal((await memberships("twice@x.test")).length, 1);
});

test("the answer doesn't show whether the invited person has an account or is a member", async () => {
  const shape = ({ res }) => [res.status, Object.keys(res.json), res.json.role];
  const unknown = await world.invite(a.id, a.owner, "unknown@x.test", "viewer");
  const elsewhere = await world.invite(a.id, a.owner, b.accountant, "viewer");
  const already = await world.invite(a.id, a.owner, a.accountant, "viewer");
  assert.deepEqual(shape(elsewhere), shape(unknown));
  assert.deepEqual(shape(already), shape(unknown));
  // Accepting it doesn't change the role a member already has.
  assert.equal((await accept(await world.signIn(a.accountant), already.token)).json.role, "accountant");
});

test("an invited stranger gets an account that nobody has a password for", async () => {
  await world.invite(a.id, a.owner, "nopass@x.test", "viewer");
  const account = world.keycloak.users.get("nopass@x.test");
  assert.deepEqual([account.emailVerified, account.credentials], [false, []]);
});

test("only a hash of the invite is stored, and the token and address are never logged", async () => {
  const { token } = await world.invite(a.id, a.owner, "hash@x.test", "viewer");
  const [row] = await world.db.inspect("SELECT * FROM invites WHERE email = 'hash@x.test'");
  assert.equal(row.token_hash.length, 32);
  assert.ok(!JSON.stringify(row).includes(token));
  const logs = JSON.stringify(world.logs);
  assert.ok(!logs.includes(token) && !logs.includes("@"));
});

test("removal ends the person's sessions and their ways back in (TC-ORG-3.2)", async () => {
  const email = "leaver@x.test";
  const member = await world.join(a.id, a.owner, email, "owner");
  await world.join(b.id, b.owner, email, "viewer");
  const old = await world.signIn(email, { at: seconds(-60) });
  assert.equal((await me(old)).status, 200); // control
  const toThemselves = await world.invite(a.id, a.owner, email, "owner");
  const toFriend = await world.invite(a.id, email, "friend@x.test", "owner");

  assert.equal((await world.call("DELETE", memberPath(a, member), { token: await world.signIn(a.owner) })).status, 204);
  assert.equal((await world.call("GET", `/v1/orgs/${a.id}`, { token: old })).status, 401);
  assert.equal((await me(old)).status, 401);
  await world.until(() => world.keycloak.signedOut.some(([realm, id]) => realm === "duebird" && id === world.keycloak.users.get(email).subject), "Keycloak sign-out");

  // Signing in again opens what's left, and the old invites are dead.
  const fresh = await world.signIn(email);
  assert.deepEqual((await me(fresh)).json.memberships.map(({ orgId }) => orgId), [b.id]);
  assert.equal((await world.call("GET", `/v1/orgs/${a.id}`, { token: fresh })).status, 404);
  assert.equal((await accept(fresh, toThemselves.token)).status, 404);
  assert.equal((await accept(await world.signIn("friend@x.test"), toFriend.token)).status, 404);

  // A new invite brings them back, with the new role.
  const back = await world.join(a.id, a.owner, email, "viewer");
  assert.equal(back.role, "viewer");
});

test("a role change ends the person's sessions and counts at once", async () => {
  const member = await world.join(a.id, a.owner, "mover@x.test", "accountant");
  const old = await world.signIn("mover@x.test", { at: seconds(-60) });
  const res = await world.call("PATCH", memberPath(a, member), { token: await world.signIn(a.owner), body: { role: "viewer" } });
  assert.deepEqual([res.status, res.json.role], [200, "viewer"]);
  assert.equal((await me(old)).status, 401);
  assert.equal((await me(await world.signIn("mover@x.test"))).json.memberships[0].role, "viewer");
});

test("nobody but an owner changes roles, their own included (TC-ORG-3.1)", async () => {
  for (const [email, member] of [[a.accountant, a.members.accountant], [a.viewer, a.members.viewer]]) {
    const token = await world.signIn(email, { mfaAge: 5 });
    for (const target of [member, a.members.mona]) {
      assert.equal((await world.call("PATCH", memberPath(a, target), { token, body: { role: "owner" } })).status, 404);
      assert.equal((await world.call("DELETE", memberPath(a, target), { token })).status, 404);
    }
    assert.notEqual((await memberships(email))[0].role, "owner");
  }
});

test("an organization keeps an owner, even when two leave at once", async () => {
  const list = async (org, email) => (await world.call("GET", `/v1/orgs/${org.id}/members`, { token: await world.signIn(email) })).json;
  const [first] = (await list(b, b.owner)).filter(({ role }) => role === "owner");
  const token = await world.signIn(b.owner);
  const demote = await world.call("PATCH", memberPath(b, first), { token, body: { role: "viewer" } });
  assert.deepEqual([demote.status, demote.json.code], [400, "last_owner"]);
  assert.equal((await world.call("DELETE", memberPath(b, first), { token })).json.code, "last_owner");

  const second = await world.join(b.id, b.owner, "second@x.test", "owner");
  const answers = await Promise.all([
    world.call("DELETE", memberPath(b, second), { token }),
    world.call("DELETE", memberPath(b, first), { token: await world.signIn("second@x.test") }),
  ]);
  assert.equal(answers.filter(({ status }) => status === 204).length, 1);
  assert.equal((await world.db.inspect("SELECT 1 FROM memberships m JOIN organizations o ON o.id = m.organization_id WHERE o.public_id = $1 AND role = 'owner' AND status = 'active'", [b.id])).length, 1);
});

test("making an owner needs a fresh MFA check, by role change or by invite (TC-AUTH-3.5)", async () => {
  const member = await world.join(a.id, a.owner, "rising@x.test", "viewer");
  const attempts = async (options) => {
    const token = await world.signIn(a.owner, options);
    return [
      await world.call("POST", `/v1/orgs/${a.id}/invites`, { token, body: { email: "boss@x.test", role: "owner" } }),
      await world.call("PATCH", memberPath(a, member), { token, body: { role: "owner" } }),
    ];
  };
  for (const options of [{}, { mfaAge: 660 }]) {
    for (const { status, json } of await attempts(options)) assert.deepEqual([status, json.code], [401, "mfa_required"]);
  }
  assert.equal((await memberships("rising@x.test"))[0].role, "viewer");
  assert.deepEqual((await attempts({ mfaAge: 590 })).map(({ status }) => status), [201, 200]);
  assert.match((await world.mailTo(a.owner, "ownerNotice")).change, /to owner/);
});

test("a signed-in account that nobody invited opens nothing", async () => {
  world.keycloak.users.set("nobody@x.test", { subject: "22222222-2222-4222-8222-222222222222", emailVerified: true, credentials: [] });
  const token = await world.signIn("nobody@x.test");
  assert.equal((await me(token)).status, 401);
  assert.equal((await world.call("GET", `/v1/orgs/${a.id}`, { token })).status, 404);
});
