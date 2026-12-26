// GET /v1/me accepts only a valid access token from the duebird realm.
// Follows TC-SSO-1.2 and TC-API-2.2 for the direct sign-in tokens (T-IDN-11, T-IDN-17).
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { exportSPKI, generateKeyPair } from "jose";
import { nile, startWorld } from "../support/world.js";

let world, sub;
before(async () => {
  world = await startWorld();
  await world.signUp(nile);
  sub = world.keycloak.users.get(nile.email).subject;
});
after(() => world.close());

const b64 = (value) => Buffer.from(JSON.stringify(value)).toString("base64url");
const claims = () => ({
  typ: "Bearer", iss: world.keycloak.issuer, aud: "duebird-api", sub, email: nile.email, email_verified: true, iat: 1, auth_time: Math.floor(Date.now() / 1000), exp: Math.floor(Date.now() / 1000) + 300,
});

async function assertRefused(options) {
  const res = await world.call("GET", "/v1/me", options);
  assert.equal(res.status, 401);
  assert.equal(res.json.code, "unauthorized");
  assert.deepEqual(Object.keys(res.json).sort(), ["code", "message", "requestId"]);
}

test("control: a valid token is accepted, so the refusals below mean something", async () => {
  const res = await world.call("GET", "/v1/me", { token: await world.keycloak.sign({ claims: { email: nile.email, sub, email: nile.email } }) });
  assert.equal(res.status, 200);
  assert.equal(res.json.email, nile.email);
});

test("missing token", () => assertRefused({}));

test("malformed credentials", async () => {
  for (const authorization of ["Bearer", "Bearer ", "Bearer x", "Bearer a.b.c", "Bearer a b", "Basic dXNlcjpwYXNz"]) {
    await assertRefused({ headers: { authorization } });
  }
});

test("expired token", async () => {
  await assertRefused({ token: await world.keycloak.sign({ claims: { email: nile.email, sub, email: nile.email }, expiresAt: Math.floor(Date.now() / 1000) - 1 }) });
});

test("signed by the wrong key, with the realm's key ID", async () => {
  const { privateKey } = await generateKeyPair("RS256");
  await assertRefused({ token: await world.keycloak.sign({ claims: { email: nile.email, sub, email: nile.email }, key: privateKey }) });
});

test("unknown key ID", async () => {
  await assertRefused({ token: await world.keycloak.sign({ claims: { email: nile.email, sub, email: nile.email }, header: { kid: "other" } }) });
});

test("wrong issuer: another realm on the same Keycloak", async () => {
  const iss = world.keycloak.issuer.replace(/duebird$/, "duebird-staff");
  await assertRefused({ token: await world.keycloak.sign({ claims: { email: nile.email, sub, iss } }) });
});

test("wrong or missing audience", async () => {
  for (const aud of ["account", undefined]) {
    await assertRefused({ token: await world.keycloak.sign({ claims: { email: nile.email, sub, aud } }) });
  }
});

test("a token of another type, such as an ID token", async () => {
  await assertRefused({ token: await world.keycloak.sign({ claims: { email: nile.email, sub, typ: "ID" } }) });
});

test("an account whose email isn't verified (SC-ORG-1.2)", async () => {
  for (const email_verified of [false, undefined, "true"]) {
    await assertRefused({ token: await world.keycloak.sign({ claims: { email: nile.email, sub, email_verified } }) });
  }
});

test("a token that doesn't say when or as whom the person signed in", async () => {
  for (const missing of [{ auth_time: undefined }, { auth_time: "now" }, { email: undefined }, { email: "nobody" }]) {
    await assertRefused({ token: await world.keycloak.sign({ claims: { sub, email: nile.email, ...missing } }) });
  }
});

test("alg none", () => assertRefused({ token: `${b64({ alg: "none" })}.${b64(claims())}.` }));

test("HS256 signed with the realm's public key", async () => {
  const input = `${b64({ alg: "HS256", kid: "duebird-key" })}.${b64(claims())}`;
  const signature = createHmac("sha256", await exportSPKI(world.keycloak.publicKey)).update(input).digest("base64url");
  await assertRefused({ token: `${input}.${signature}` });
});

test("a valid token for an account with no organization", async () => {
  await assertRefused({ token: await world.keycloak.sign({ claims: { email: nile.email, sub: "00000000-0000-4000-8000-000000000000" } }) });
});

test("refusals are logged without the token (SC-X.9)", async () => {
  const token = await world.keycloak.sign({ claims: { email: nile.email, sub, aud: "account" } });
  world.logs.length = 0;
  await world.call("GET", "/v1/me", { token });
  assert.equal(world.logs[0].event, "auth.request_refused");
  assert.ok(!JSON.stringify(world.logs).includes(token));
});

test("unreachable signing keys deny the request instead of allowing it", async () => {
  // A fresh API, so no keys are cached.
  const fresh = await startWorld();
  try {
    const token = await fresh.keycloak.sign({ claims: { sub, email: nile.email } });
    fresh.keycloak.state.failWith = 500;
    const res = await fresh.call("GET", "/v1/me", { token });
    assert.equal(res.status, 503);
    assert.equal(res.json.code, "unavailable");
  } finally {
    await fresh.close();
  }
});
