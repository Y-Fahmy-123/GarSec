// Organization A can't reach organization B's data. TC-X.3, TC-ORG-4.1
// (T-TEN-08, T-TEN-16, T-TEN-34, T-TEN-35).
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { createDatabase } from "../../src/db/database.js";
import { createRepositories } from "../../src/db/repositories.js";
import { delta, nile, startWorld } from "../support/world.js";

let world, a, b;
before(async () => {
  world = await startWorld();
  await world.signUp(nile);
  await world.signUp(delta);
  const contextOf = async (org) => {
    const { user, memberships } = await world.db.database.resolveCaller(world.keycloak.users.get(org.email).subject);
    return { ...memberships[0], userId: user.id };
  };
  a = await contextOf(nile);
  b = await contextOf(delta);
});
after(() => world.close());

test("each owner sees only their own organization, whatever the request names", async () => {
  const [rowB] = await world.db.inspect("SELECT id, public_id FROM organizations WHERE name = $1", [delta.organizationName]);
  const token = await world.signIn(nile.email);
  const guesses = [
    ["/v1/me", {}],
    [`/v1/me?orgId=${rowB.public_id}&organizationId=${rowB.id}`, {}],
    ["/v1/me", { "x-org-id": String(rowB.id), "x-organization-id": rowB.public_id }],
  ];
  for (const [path, headers] of guesses) {
    const res = await world.call("GET", path, { token, headers });
    assert.equal(res.status, 200);
    assert.equal(res.json.email, nile.email);
    assert.deepEqual(res.json.memberships.map((m) => m.orgName), [nile.organizationName]);
    assert.ok(!res.text.includes(rowB.public_id));
  }
});

test("concurrent requests for A and B never mix", async () => {
  const tokens = [await world.signIn(nile.email), await world.signIn(delta.email)];
  const answers = await Promise.all(Array.from({ length: 20 }, (_, i) =>
    world.call("GET", "/v1/me", { token: tokens[i % 2] })));
  answers.forEach((res, i) => assert.equal(res.json.email, [nile, delta][i % 2].email));
});

test("the repository doesn't return B's user to A, even with the right ID", async () => {
  assert.notEqual(a.organizationId, b.organizationId);
  const find = (context, userId) => world.db.database.withOrganization(context, ({ members }) => members.findByUser(userId));
  assert.equal((await find(b, b.userId)).email, delta.email); // control: the ID is real
  assert.equal(await find(a, b.userId), null);
});

test("the repository can't be used without an organization", async () => {
  for (const context of [undefined, {}, { organizationId: "" }, { organizationId: "1 OR 1=1" }]) {
    await assert.rejects(world.db.database.withOrganization(context, () => assert.fail("ran")), TypeError);
  }
});

// There are two layers, and each hides a failure of the other. The next tests
// switch one off to check the other alone.
test("the repository's own filter holds without row-level security", async () => {
  const asSuperuser = async (text, values) => ({ rows: await world.db.inspect(text, values) });
  assert.equal((await createRepositories(asSuperuser, b).members.findByUser(b.userId)).email, delta.email); // control
  assert.equal(await createRepositories(asSuperuser, a).members.findByUser(b.userId), null);
});

test("the organization ends with its transaction, even if the reset is lost", async () => {
  const noReset = createDatabase({
    async connect() {
      const client = await world.db.pool.connect();
      return { ...client, query: async (text, values) => (text.startsWith("RESET") ? undefined : client.query(text, values)) };
    },
  });
  await noReset.withOrganization(a, ({ members }) => members.findByUser(a.userId));
  await assert.rejects(asApi(null, "SELECT * FROM users"));
});

// Row-level security, tested on its own: these queries forget their filter.
async function asApi(organizationId, text, values) {
  const client = await world.db.pool.connect();
  try {
    await client.query("BEGIN");
    if (organizationId) await client.query("SELECT set_config('app.current_org', $1, true)", [organizationId]);
    return (await client.query(text, values)).rows;
  } finally {
    await client.query("ROLLBACK");
    client.release();
  }
}

test("a query with no filter still returns only the current organization", async () => {
  assert.deepEqual((await asApi(a.organizationId, "SELECT email FROM users")).map((r) => r.email), [nile.email]);
  assert.deepEqual((await asApi(a.organizationId, "SELECT name FROM organizations")).map((r) => r.name), [nile.organizationName]);
  assert.equal((await world.db.inspect("SELECT 1 FROM users")).length, 2); // control: both exist
});

test("a query with no organization set fails, including on a reused connection", async () => {
  for (const table of ["users", "organizations", "memberships"]) await assert.rejects(asApi(null, `SELECT * FROM ${table}`));
});

test("A can't write into B, table by table", async () => {
  const org = b.organizationId;
  for (const [text, values] of [
    ["INSERT INTO memberships (organization_id, user_id, role) VALUES ($1, $2, 'owner')", [org, a.userId]],
    ["INSERT INTO invites (organization_id, email, role, token_hash, invited_by, expires_at) VALUES ($1, 'x', 'owner', 'x', $2, now())", [org, a.userId]],
    ["INSERT INTO sso_configs (organization_id, protocol, issuer, version) VALUES ($1, 'saml', 'x', gen_random_uuid())", [org]],
    ["INSERT INTO sso_domains (organization_id, domain, txt_token) VALUES ($1, 'x', 'x')", [org]],
    ["INSERT INTO user_identities (organization_id, user_id, subject) VALUES ($1, $2, 'x')", [org, a.userId]],
  ]) await assert.rejects(asApi(a.organizationId, text, values), /row-level security/, text);
  // Updates and deletes find nothing to change.
  for (const text of [
    "UPDATE memberships SET role = 'viewer' WHERE organization_id = $1 RETURNING id",
    "UPDATE users SET sessions_ended_at = now() WHERE id IN (SELECT user_id FROM memberships WHERE organization_id = $1) RETURNING id",
  ]) assert.deepEqual(await asApi(a.organizationId, text, [org]), []);
});

test("a user row can't be changed outside an organization the person is in", async () => {
  assert.deepEqual(await asApi(a.organizationId, "UPDATE users SET sessions_ended_at = now() WHERE id = $1 RETURNING id", [b.userId]), []);
  assert.equal((await asApi(b.organizationId, "UPDATE users SET sessions_ended_at = now() WHERE id = $1 RETURNING id", [b.userId])).length, 1); // control
  for (const text of ["UPDATE users SET email = 'x'", "INSERT INTO users (email, display_name) VALUES ('x', 'x')", "DELETE FROM users"]) {
    await assert.rejects(asApi(a.organizationId, text), /permission denied/, text);
  }
});

test("pending signups can't be read, only used with their token", async () => {
  await assert.rejects(asApi(a.organizationId, "SELECT * FROM signups"), /permission denied/);
});

// Row-level security skips a table's owner, and FORCE is off because
// resolve_caller depends on that (ADR-002, spike 1). So the design holds only
// while the API's role isn't an owner, directly or through another role.
// Superusers count as members of every role, so this covers them too.
test("duebird_api owns nothing and can't become an owner or skip row-level security", async () => {
  const owned = (role) => world.db.inspect(`
    SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname NOT LIKE 'pg\\_%' AND n.nspname <> 'information_schema'
       AND pg_has_role($1, c.relowner, 'MEMBER')`, [role]);
  const tables = (await owned("duebird_migrator")).map((row) => row.relname);
  assert.ok(tables.includes("users") && tables.includes("organizations")); // control: the query finds owners
  assert.deepEqual(await owned("duebird_api"), []);
  assert.deepEqual(
    await world.db.inspect("SELECT rolsuper, rolbypassrls, rolcreaterole FROM pg_roles WHERE rolname = 'duebird_api'"),
    [{ rolsuper: false, rolbypassrls: false, rolcreaterole: false }]);
});

test("every table with an organization has row-level security and a policy", async () => {
  const unprotected = await world.db.inspect(`
    SELECT c.relname FROM pg_class c
     WHERE c.relkind IN ('r', 'p') AND c.relnamespace = 'public'::regnamespace
       AND c.relname <> 'schema_migrations'
       AND NOT (c.relrowsecurity AND EXISTS (SELECT 1 FROM pg_policy p WHERE p.polrelid = c.oid))`);
  assert.deepEqual(unprotected, []);
});
