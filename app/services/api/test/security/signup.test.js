// Signup doesn't reveal who has an account, the account needs a verified email,
// and passwords stay in Keycloak. TC-ORG-1.1 (status and body), TC-X.9
// (T-IDN-08, T-IDN-28).
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { setTimeout as sleep } from "node:timers/promises";
import { nile, startWorld } from "../support/world.js";

let world;
before(async () => {
  world = await startWorld();
  await world.signUp(nile);
});
after(() => world.close());

// The message is sent after the response, so wait for its outcome in the log.
async function logged(event, subject) {
  for (let i = 0; i < 100; i += 1) {
    if (world.logs.some((entry) => entry.event === event && entry.subject === subject)) return;
    await sleep(10);
  }
  assert.fail(`${event} was not logged`);
}

test("a new account is unverified, can't be used yet, and gets a 24-hour link", async () => {
  const account = world.keycloak.users.get(nile.email);
  assert.equal(account.emailVerified, false);
  assert.deepEqual(account.requiredActions, ["VERIFY_EMAIL"]);
  await logged("org.verification_sent", account.subject);
  assert.deepEqual(account.mailed, { lifespan: "86400" });
});

test("signing up with a known email gets the same answer and changes nothing", async () => {
  const fresh = await world.signUp({ ...nile, email: "new@nile.test" });
  await logged("org.verification_sent", world.keycloak.users.get("new@nile.test").subject);
  const rows = () => world.db.inspect("SELECT o.name, u.email FROM organizations o LEFT JOIN users u ON u.organization_id = o.id ORDER BY o.id");
  const [rowsBefore, accountBefore] = [await rows(), structuredClone(world.keycloak.users.get(nile.email))];
  const repeat = await world.signUp({
    ...nile, email: nile.email.toUpperCase(), organizationName: "Squatter", password: "PLACEHOLDER-other",
  });
  assert.deepEqual([repeat.status, repeat.text], [fresh.status, fresh.text]);
  assert.equal(repeat.status, 202);
  assert.deepEqual(await rows(), rowsBefore);
  assert.deepEqual(world.keycloak.users.get(nile.email), accountBefore);
});

test("a mail failure doesn't change the answer", async () => {
  world.keycloak.state.mailFails = true;
  try {
    const res = await world.signUp({ ...nile, email: "nomail@nile.test" });
    assert.deepEqual([res.status, res.text], [202, ""]);
    await logged("org.verification_failed", world.keycloak.users.get("nomail@nile.test").subject);
  } finally {
    world.keycloak.state.mailFails = false;
  }
});

test("the password and email appear in no log, and the password in no table", async () => {
  const stored = JSON.stringify(await world.db.inspect("SELECT * FROM users"));
  assert.ok(stored.includes(nile.email)); // control
  assert.ok(!stored.includes(nile.password));
  const logs = JSON.stringify(world.logs);
  assert.ok(logs.includes("org.created")); // control
  for (const secret of [nile.password, nile.email]) assert.ok(!logs.includes(secret));
});
