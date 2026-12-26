// Signup and login don't reveal who has an account, and passwords stay in
// Keycloak. TC-ORG-1.1 (status and body), TC-X.9 (T-IDN-08).
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { delta, nile, startWorld } from "../support/world.js";

let world;
before(async () => {
  world = await startWorld();
  await world.signUp(nile);
});
after(() => world.close());

const login = (email, password) => world.call("POST", "/v1/auth/login", { body: { email, password } });
const visible = ({ status, json: { requestId, ...body } }) => ({ status, body });

test("a failed login looks the same for a wrong password, an unknown and a disabled account", async () => {
  await world.signUp(delta);
  world.keycloak.users.get(delta.email).enabled = false;
  const expected = {
    status: 401, body: { code: "invalid_credentials", message: "The email or password is incorrect." },
  };
  assert.deepEqual(visible(await login(nile.email, "not the password")), expected);
  assert.deepEqual(visible(await login("nobody@nile.test", "not the password")), expected);
  assert.deepEqual(visible(await login(delta.email, delta.password)), expected);
});

test("control: the right password signs in, in any letter case of the email", async () => {
  const res = await login(nile.email.toUpperCase(), nile.password);
  assert.equal(res.status, 200);
  assert.deepEqual(Object.keys(res.json).sort(), ["access_token", "expires_in", "token_type"]);
  assert.equal(res.headers.get("cache-control"), "no-store");
});

test("signing up with a known email gets the same answer and changes nothing", async () => {
  const fresh = await world.signUp({ ...nile, email: "new@nile.test" });
  const rows = () => world.db.inspect("SELECT o.name, u.email FROM organizations o LEFT JOIN users u ON u.organization_id = o.id ORDER BY o.id");
  const before = await rows();
  const repeat = await world.signUp({ ...nile, organizationName: "Squatter", password: "PLACEHOLDER-other" });
  assert.deepEqual([repeat.status, repeat.text], [fresh.status, fresh.text]);
  assert.equal(repeat.status, 202);
  assert.deepEqual(await rows(), before);
  assert.equal(world.keycloak.users.get(nile.email).password, nile.password);
});

test("passwords appear in neither the database nor the logs", async () => {
  await login(nile.email, "PLACEHOLDER-wrong");
  const stored = JSON.stringify(await world.db.inspect("SELECT * FROM users"));
  const logged = JSON.stringify(world.logs);
  for (const secret of [nile.password, "PLACEHOLDER-wrong"]) {
    assert.ok(!stored.includes(secret));
    assert.ok(!logged.includes(secret));
  }
  assert.ok(world.logs.some(({ event }) => event === "auth.sign_in_failed"));
});
