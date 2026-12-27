// Two-step signup: nothing exists until the email is verified, the answer never
// shows who has an account, and nobody can wait behind someone else's address.
// TC-ORG-1.1 (status and body), TC-ORG-1.2, TC-X.9 (T-IDN-08, T-IDN-28).
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { nile, startWorld } from "../support/world.js";

let world;
before(async () => { world = await startWorld(); });
after(() => world.close());

const request = (body) => world.call("POST", "/v1/signup", { body });
const verify = (token) => world.call("POST", "/v1/signup/verify", { body: { token } });
const count = async (table) => (await world.db.inspect(`SELECT 1 FROM ${table}`)).length;
const signupToken = async (email) => (await world.mailTo(email, "signup")).token;

test("nothing is created until the emailed token comes back", async () => {
  const res = await request(nile);
  assert.deepEqual([res.status, res.text], [202, ""]);
  const token = await signupToken(nile.email);
  assert.equal(await count("organizations"), 0);
  assert.equal(await count("users"), 0);
  assert.equal(world.keycloak.users.size, 0);

  const verified = await verify(token);
  assert.equal(verified.status, 201);
  assert.equal(verified.json.name, nile.organizationName);
  const account = world.keycloak.users.get(nile.email);
  assert.equal(account.emailVerified, true);
  assert.deepEqual(account.credentials, []); // the owner chooses a password, by email
  await world.logged("org.password_mail_sent");
  assert.deepEqual(account.mailed, { actions: ["UPDATE_PASSWORD"], lifespan: "86400" });
  const me = await world.call("GET", "/v1/me", { token: await world.signIn(nile.email) });
  assert.deepEqual(me.json.memberships, [{ orgId: verified.json.id, orgName: nile.organizationName, role: "owner" }]);
});

test("a token works once, also for two requests at the same time, and for 24 hours", async () => {
  await request({ email: "once@x.test", organizationName: "Once" });
  const token = await signupToken("once@x.test");
  const before = await count("organizations");
  const answers = await Promise.all([verify(token), verify(token)]);
  assert.deepEqual(answers.map(({ status }) => status).sort(), [201, 404]);
  assert.equal((await verify(token)).status, 404);
  assert.equal(await count("organizations"), before + 1);

  await request({ email: "late@x.test", organizationName: "Late" });
  const late = await signupToken("late@x.test");
  const [{ hours }] = await world.db.inspect("SELECT round(extract(epoch FROM expires_at - now()) / 3600) AS hours FROM signups WHERE email = 'late@x.test'");
  assert.equal(Number(hours), 24);
  await world.db.inspect("UPDATE signups SET expires_at = now() - interval '1 second' WHERE email = 'late@x.test'");
  const refused = await verify(late);
  assert.deepEqual([refused.status, refused.json.message], [404, (await verify("x".repeat(43))).json.message]);
  assert.equal(world.keycloak.users.has("late@x.test"), false);
});

test("only a hash of the token is stored", async () => {
  await request({ email: "hash@x.test", organizationName: "Hash" });
  const token = await signupToken("hash@x.test");
  assert.ok(Buffer.from(token, "base64url").length >= 16); // SC-X.12
  const [row] = await world.db.inspect("SELECT * FROM signups WHERE email = 'hash@x.test'");
  assert.ok(row.token_hash.length === 32);
  assert.ok(!JSON.stringify(row).includes(token) && !Buffer.from(row.token_hash).includes(Buffer.from(token, "base64url")));
});

test("a stranger who signed up first with a password ends up with nothing", async () => {
  // How accounts looked before two-step signup: unverified, with the password
  // of whoever typed the address.
  const email = "victim@shop.test";
  world.keycloak.users.set(email, { subject: "11111111-1111-4111-8111-111111111111", emailVerified: false, credentials: [{ value: "stranger" }], mailed: null });
  const res = await world.signUp({ email, organizationName: "Victim's shop" });
  assert.equal(res.status, 201);
  const account = world.keycloak.users.get(email);
  assert.deepEqual(account.credentials, []);
  assert.equal(account.emailVerified, true);
});

test("someone with an account gets the same answer, keeps their password, and gains an organization", async () => {
  const account = world.keycloak.users.get(nile.email);
  account.credentials.push({ value: "their own" });
  const known = await request({ email: nile.email.toUpperCase(), organizationName: "Second" });
  const unknown = await request({ email: "fresh@x.test", organizationName: "Second" });
  assert.deepEqual([known.status, known.text], [unknown.status, unknown.text]);
  await signupToken("fresh@x.test");
  const { token } = await world.until(() => world.mail.filter((m) => m.email === nile.email && m.kind === "signup")[1], "second mail");
  assert.equal((await verify(token)).status, 201);
  assert.equal(account.credentials.length, 1);
  const me = await world.call("GET", "/v1/me", { token: await world.signIn(nile.email) });
  assert.deepEqual(me.json.memberships.map(({ orgName, role }) => [orgName, role]), [[nile.organizationName, "owner"], ["Second", "owner"]]);
});

test("a mail failure doesn't change the answer", async () => {
  world.state.mailFails = true;
  try {
    const res = await request({ email: "nomail@x.test", organizationName: "No mail" });
    assert.deepEqual([res.status, res.text], [202, ""]);
    await world.logged("org.signup_mail_failed");
  } finally {
    world.state.mailFails = false;
  }
});

test("if Keycloak fails halfway, the same link works again", async () => {
  await request({ email: "retry@x.test", organizationName: "Retry" });
  const token = await signupToken("retry@x.test");
  const before = await count("organizations");
  world.keycloak.state.failWith = 500;
  assert.equal((await verify(token)).status, 503);
  world.keycloak.state.failWith = null;
  assert.equal(await count("organizations"), before);
  assert.equal((await verify(token)).status, 201);
});

test("no email address or token appears in the logs", () => {
  const logs = JSON.stringify(world.logs);
  assert.ok(logs.includes("org.created")); // control
  assert.ok(!logs.includes("@"));
  for (const { token } of world.mail) if (token) assert.ok(!logs.includes(token));
});
