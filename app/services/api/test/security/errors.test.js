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
      startSignup: (input) => database.startSignup(breakDatabase ? { ...input, email: null } : input),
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

const verify = (token) => world.call("POST", "/v1/signup/verify", { body: { token } });
const requested = async (email) => {
  assert.equal((await world.call("POST", "/v1/signup", { body: { ...nile, email } })).status, 202);
  return (await world.mailTo(email, "signup")).token;
};
const organizations = async () => (await world.db.inspect("SELECT 1 FROM organizations")).length;

test("a database failure on every kind of route", async () => {
  const token = await world.signIn(nile.email);
  const link = await requested("half@nile.test");
  breakDatabase = true;
  try {
    assertGeneric(await world.call("GET", "/v1/me", { token }), 503);
    assertGeneric(await world.call("POST", "/v1/signup", { body: { ...nile, email: "none@nile.test" } }), 500);
    assertGeneric(await verify(link), 500);
  } finally {
    breakDatabase = false;
  }
  // Neither half of the organization was kept, so the same link still works.
  assert.equal(await organizations(), 1);
  assert.equal((await verify(link)).status, 201);
});

test("a Keycloak failure denies and creates nothing", async () => {
  const link = await requested("other@nile.test");
  const before = await organizations();
  world.keycloak.state.failWith = 500;
  try {
    assertGeneric(await verify(link), 503);
  } finally {
    world.keycloak.state.failWith = null;
  }
  assert.equal(await organizations(), before);
});

test("broken JSON, oversized bodies and unknown paths", async () => {
  const path = "/v1/signup";
  assertGeneric(await world.call("POST", path, { body: "{\"email\": " }), 400);
  assertGeneric(await world.call("POST", path, { body: { email: "x".repeat(20_000) } }), 400);
  assertGeneric(await world.call("POST", path), 400);
  for (const unknown of ["/v1/nothing", "/V1/me", "/v1/ME", "/v1/me/", "/v1//me", "/v1%2fme"]) {
    assertGeneric(await world.call("GET", unknown), 404);
  }
  assertGeneric(await world.call("GET", "/%"), 404);
});

test("unknown and server-set fields are refused and store nothing", async () => {
  const rows = () => world.db.inspect("SELECT * FROM signups ORDER BY id");
  const before = await rows();
  const send = (extra) => world.call("POST", "/v1/signup", { body: { ...nile, email: "extra@nile.test", ...extra } });
  for (const extra of [{ role: "owner" }, { organizationId: 1 }, { id: 1 }, { password: "PLACEHOLDER-secret" }, { credit_balance: 100 }]) {
    assertGeneric(await send(extra), 400);
  }
  for (const bad of [{ email: "nope" }, { organizationName: "" }, { organizationName: "a\u0000b" }, { organizationName: "a\r\nBcc: x@y.test" }, { email: ["a@b.test"] }, { referralCode: "no spaces" }]) {
    assertGeneric(await send(bad), 400);
  }
  assert.deepEqual(await rows(), before);
});

test("SQL in a text field is stored as text", async () => {
  const organizationName = "'); DROP TABLE users; --";
  await world.signUp({ email: "quotes@nile.test", organizationName });
  const me = await world.call("GET", "/v1/me", { token: await world.signIn("quotes@nile.test") });
  assert.equal(me.json.memberships[0].orgName, organizationName);
});
