// Failures never show internals, and never leave half an organization behind.
// TC-X.4, TC-X.7 (T-TEN-15, T-TEN-21, T-TEN-36).
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { nile, startWorld } from "../support/world.js";

let world, breakDatabase = false;
before(async () => {
  world = await startWorld({
    // Real PostgreSQL errors, raised by breaking the calls on the way in.
    wrapDatabase: (database) => ({
      ...database,
      resolveCaller: (subject) => breakDatabase
        ? world.db.pool.connect().then(async (client) => {
          try { return await client.query("SELECT secret_column FROM missing_table"); } finally { client.release(); }
        })
        : database.resolveCaller(subject),
      createOrganization: (input) => database.createOrganization(
        breakDatabase ? { ...input, owner: { ...input.owner, displayName: null } } : input),
    }),
  });
  await world.signUp(nile);
});
after(() => world.close());

function assertGeneric(res, status) {
  assert.equal(res.status, status);
  assert.deepEqual(Object.keys(res.json).sort(), ["code", "message", "requestId"]);
  assert.doesNotMatch(res.text, /select|insert|column|relation|table|constraint|postgres|keycloak|node_modules|\bat |127\.0\.0\.1|SyntaxError/i);
}

test("a database failure on every endpoint that uses it", async () => {
  const token = await world.signIn(nile);
  breakDatabase = true;
  try {
    assertGeneric(await world.call("GET", "/v1/me", { token }), 503);
    assertGeneric(await world.signUp({ ...nile, email: "half@nile.test" }), 500);
  } finally {
    breakDatabase = false;
  }
  // Neither half was kept, so the same person can try again.
  assert.equal(world.keycloak.users.has("half@nile.test"), false);
  assert.equal((await world.db.inspect("SELECT 1 FROM organizations")).length, 1);
  assert.equal((await world.signUp({ ...nile, email: "half@nile.test" })).status, 202);
  assert.equal(world.keycloak.users.has("half@nile.test"), true);
});

test("a Keycloak failure denies and creates nothing", async () => {
  const count = async () => (await world.db.inspect("SELECT 1 FROM organizations")).length;
  const before = await count();
  world.keycloak.state.failWith = 500;
  try {
    assertGeneric(await world.call("POST", "/v1/auth/login", { body: { email: nile.email, password: nile.password } }), 503);
    assertGeneric(await world.signUp({ ...nile, email: "other@nile.test" }), 503);
  } finally {
    world.keycloak.state.failWith = null;
  }
  assert.equal(await count(), before);
});

test("broken JSON, oversized bodies and unknown paths", async () => {
  for (const path of ["/v1/organizations", "/v1/auth/login"]) {
    assertGeneric(await world.call("POST", path, { body: "{\"email\": " }), 400);
    assertGeneric(await world.call("POST", path, { body: { email: "x".repeat(20_000) } }), 400);
    assertGeneric(await world.call("POST", path), 400);
  }
  for (const path of ["/v1/nothing", "/V1/me", "/v1/ME", "/v1/me/", "/v1//me", "/v1%2fme"]) {
    assertGeneric(await world.call("GET", path), 404);
  }
  assertGeneric(await world.call("GET", "/%"), 404);
});

test("unknown and server-set fields are refused and store nothing", async () => {
  const rows = () => world.db.inspect("SELECT * FROM users ORDER BY id");
  const before = await rows();
  for (const extra of [{ role: "owner" }, { organizationId: 1 }, { id: 1 }, { keycloakSubject: "x" }, { credit_balance: 100 }]) {
    assertGeneric(await world.signUp({ ...nile, email: "extra@nile.test", ...extra }), 400);
  }
  for (const bad of [{ email: "nope" }, { password: "elevenchars" }, { organizationName: "" }, { displayName: "a\u0000b" }, { email: ["a@b.test"] }]) {
    assertGeneric(await world.signUp({ ...nile, email: "extra@nile.test", ...bad }), 400);
  }
  assert.deepEqual(await rows(), before);
});

test("SQL in a text field is stored as text", async () => {
  const organizationName = "'); DROP TABLE users; --";
  await world.signUp({ ...nile, email: "quotes@nile.test", organizationName });
  const me = await world.call("GET", "/v1/me", { token: await world.signIn({ ...nile, email: "quotes@nile.test" }) });
  assert.equal(me.json.memberships[0].orgName, organizationName);
});
