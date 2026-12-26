// The whole slice against real PostgreSQL and Keycloak (app/compose.yaml).
// Not part of `make test`, which needs no containers; run it with `make e2e`.
import { test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";

const base = process.env.API_URL || "http://127.0.0.1:8080";
const unique = randomBytes(4).toString("hex");
const person = (name) => ({
  organizationName: `${name} ${unique}`, email: `${name}-${unique}@example.test`,
  displayName: name, password: randomBytes(12).toString("hex"),
});

async function call(method, path, { body, token } = {}) {
  const res = await fetch(base + path, {
    method,
    headers: { ...(body && { "content-type": "application/json" }), ...(token && { authorization: `Bearer ${token}` }) },
    body: body && JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, text, json: text ? JSON.parse(text) : undefined };
}
const signUp = (body) => call("POST", "/v1/organizations", { body });
const login = (email, password) => call("POST", "/v1/auth/login", { body: { email, password } });
const visible = ({ status, json: { requestId, ...body } }) => ({ status, body });

test("two owners sign up, sign in, and each sees only their own organization", async () => {
  for (const owner of [person("nile"), person("delta")]) {
    assert.equal((await signUp(owner)).status, 202);
    const signedIn = await login(owner.email, owner.password);
    assert.equal(signedIn.status, 200, signedIn.text);
    assert.ok(signedIn.json.expires_in <= 900);
    const me = await call("GET", "/v1/me", { token: signedIn.json.access_token });
    assert.equal(me.status, 200, me.text);
    assert.equal(me.json.email, owner.email);
    assert.deepEqual(me.json.memberships.map((m) => [m.orgName, m.role]), [[owner.organizationName, "owner"]]);

    // The same real token with its signature damaged.
    const [head, claims, signature] = signedIn.json.access_token.split(".");
    const damaged = [head, claims, (signature[0] === "A" ? "B" : "A") + signature.slice(1)].join(".");
    assert.equal((await call("GET", "/v1/me", { token: damaged })).status, 401);
  }
});

test("Keycloak's refusals all look the same, and a known email isn't revealed", async () => {
  const owner = person("mona");
  const first = await signUp(owner);
  const repeat = await signUp({ ...owner, password: randomBytes(12).toString("hex") });
  assert.deepEqual([repeat.status, repeat.text], [first.status, first.text]);
  assert.equal((await login(owner.email, owner.password)).status, 200); // the first password still stands

  const wrong = visible(await login(owner.email, "not the password"));
  assert.equal(wrong.status, 401);
  assert.deepEqual(visible(await login(`nobody-${unique}@example.test`, "not the password")), wrong);

  // TC-AUTH-1.1: after repeated failures even the right password is refused.
  for (let i = 0; i < 6; i += 1) assert.deepEqual(visible(await login(owner.email, "not the password")), wrong);
  assert.deepEqual(visible(await login(owner.email, owner.password)), wrong);
});
