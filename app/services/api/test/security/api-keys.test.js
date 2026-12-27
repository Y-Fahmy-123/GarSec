// API keys and the tokens they're exchanged for. TC-API-1.1, 2.1 and 2.2, TC-ORG-3.2 and
// 3.3 for keys (T-MON-29, T-IDN-16, 17, 25, AB-07, 48, 49, 63).
import { after, before, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { createHash, createHmac, createPublicKey } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createLocalJWKSet, decodeJwt, decodeProtectedHeader, generateKeyPair, SignJWT } from "jose";
import { createApiTokens } from "../../src/auth/api-tokens.js";
import { createTokenVerifier } from "../../src/auth/tokens.js";
import { seconds } from "../support/keycloak.js";
import { API_ISSUER, startWorld } from "../support/world.js";

let world, a, b, owner;
before(async () => {
  world = await startWorld();
  ({ a, b } = await world.populate());
  owner = await world.signIn(a.owner, { mfaAge: 5 });
});
beforeEach(() => world.db.inspect("UPDATE api_keys SET created_at = created_at - interval '1 day', revoked_at = coalesce(revoked_at, now())"));
after(() => world.close());

const keys = (org = a) => `/v1/orgs/${org.id}/api-keys`;
const list = async (org = a) => (await world.call("GET", keys(org), { token: await world.signIn(org.owner) })).json;
const revoke = (id, token = owner) => world.call("DELETE", `${keys()}/${id}`, { token });
const customers = (token, org = a) => world.call("GET", `/v1/orgs/${org.id}/customers`, { token });
const ask = (key, scope) => world.exchange(key, { grant_type: "client_credentials", ...(scope !== undefined && { scope }) });

test("a key is shown once, and only its hash is stored (SC-API-1.1)", async () => {
  world.logs.length = 0;
  const { key, ...rest } = await world.addKey(a, ["invoices:read"], { name: "Books", expiresInDays: 30 });
  assert.match(key, /^dbk_live_[0-9a-f]{64}$/); // 256 random bits
  assert.deepEqual([rest.name, rest.prefix, rest.scopes, rest.lastUsedAt], ["Books", key.slice(0, 13), ["invoices:read"], null]);
  const days = (new Date(rest.expiresAt) - Date.now()) / 86_400_000;
  assert.ok(days > 29.9 && days < 30.1);
  assert.deepEqual(await list(), [rest]);
  const [row] = await world.db.inspect("SELECT * FROM api_keys WHERE public_id = $1", [rest.id]);
  assert.deepEqual(Buffer.from(row.key_hash), createHash("sha256").update(key).digest());
  const { change } = await world.mailTo(a.owner, "ownerNotice");
  for (const [where, text] of Object.entries({ row: JSON.stringify(row), logs: JSON.stringify(world.logs), mail: change })) assert.ok(!text.includes(key.slice(13)), where);
});

test("the database gives the API no way to read a hash back", async () => {
  await world.addKey(a, ["invoices:read"]);
  const client = await world.db.pool.connect();
  try {
    await client.query("SELECT set_config('app.current_org', '1', false)");
    assert.ok((await client.query("SELECT prefix FROM api_keys")).rows.length > 0); // control
    await assert.rejects(client.query("SELECT key_hash FROM api_keys"), /permission denied/);
  } finally {
    await client.query("RESET app.current_org");
    client.release();
  }
});

test("our secret scanners know the shape of a key", async () => {
  const rules = await readFile(new URL("../../../../../.gitleaks.toml", import.meta.url), "utf8");
  const pattern = new RegExp(/id = "duebird-api-key"[\s\S]*?regex = '''(.+?)'''/.exec(rules)[1]);
  assert.match(`DUEBIRD_KEY=${(await world.addKey(a, ["invoices:read"])).key}`, pattern);
});

test("creating one needs a fresh MFA check and tells every owner (SC-AUTH-3.5)", async () => {
  const body = { name: "x", scopes: ["invoices:read"] };
  for (const token of [await world.signIn(a.owner), await world.signIn(a.owner, { mfaAge: 660 })]) {
    assert.equal((await world.call("POST", keys(), { token, body })).json.code, "mfa_required");
  }
  assert.deepEqual(await list(), []);
  world.mail.length = 0;
  const { prefix } = await world.addKey(a, ["refunds:write"]);
  const { change } = await world.mailTo(a.owner, "ownerNotice");
  assert.ok(change.includes(prefix) && change.includes("refunds:write"));
});

test("only scopes and lifetimes from the contract are accepted", async () => {
  for (const change of [{ scopes: [] }, { scopes: ["everything"] }, { scopes: ["invoices:read", "invoices:read"] }, { scopes: "invoices:read" }, { scopes: undefined },
    { expiresInDays: 0 }, { expiresInDays: 366 }, { expiresInDays: 1.5 }, { name: "x".repeat(81) }, { name: undefined }, { key: "dbk_mine" }, { createdBy: "x" }]) {
    assert.equal((await world.call("POST", keys(), { token: owner, body: { name: "x", scopes: ["invoices:read"], ...change } })).status, 400, JSON.stringify(change));
  }
  assert.deepEqual(await list(), []);
});

test("an organization creates 10 keys a day at most, also all at once (sensitive-flows.md)", async () => {
  const create = () => world.call("POST", keys(), { token: owner, body: { name: "x", scopes: ["invoices:read"] } });
  world.mail.length = 0;
  const answers = await Promise.all(Array.from({ length: 11 }, create));
  assert.deepEqual(answers.map(({ status }) => status).sort(), [...Array(10).fill(201), 429]);
  await world.until(() => world.mail.some(({ change }) => /limit of 10 new API keys/.test(change)), "notice about the limit");
  assert.ok(world.logs.some(({ event, alert }) => event === "api_key.limit" && alert));
  await world.addKey(b, ["invoices:read"]); // others can go on
});

test("an organization has 50 active keys at most", async () => {
  await world.db.inspect(`INSERT INTO api_keys (organization_id, name, prefix, key_hash, scopes, created_by, created_at)
    SELECT o.id, 'x', 'x', sha256(n::text::bytea), '{invoices:read}', (SELECT min(user_id) FROM memberships WHERE organization_id = o.id), now() - interval '2 days'
      FROM organizations o, generate_series(1, 50) n WHERE o.public_id = $1`, [a.id]);
  assert.equal((await world.call("POST", keys(), { token: owner, body: { name: "x", scopes: ["invoices:read"] } })).json.code, "too_many_keys");
});

// --- Exchange ---

test("a key becomes a token for 15 minutes, with the scopes that were asked for", async () => {
  const key = await world.addKey(a, ["customers:read", "invoices:read"]);
  const { status, json, headers } = await ask(key, "customers:read");
  assert.equal(status, 200);
  assert.equal(headers.get("cache-control"), "no-store");
  assert.deepEqual({ ...json, access_token: null }, { access_token: null, token_type: "Bearer", expires_in: 900, scope: "customers:read" });
  const claims = decodeJwt(json.access_token);
  assert.deepEqual([claims.iss, claims.aud, claims.sub, claims.scope, claims.exp - claims.iat], [API_ISSUER, "duebird-api", key.id, "customers:read", 900]);
  assert.equal(decodeProtectedHeader(json.access_token).alg, "RS256");
  assert.ok(!json.access_token.includes(a.id) && !JSON.stringify(claims).includes("@"));
  assert.equal((await customers(json.access_token)).status, 200);
  assert.equal((await world.call("GET", `/v1/orgs/${a.id}/invoices`, { token: json.access_token })).status, 404); // the key could, this token can't
  assert.ok((await list())[0].lastUsedAt);
});

test("asking for more than the key has gets nothing at all (SC-API-2.1, AB-49)", async () => {
  const key = await world.addKey(a, ["customers:read", "invoices:read"]);
  const writes = ["customers:write", "invoices:write", "refunds:write", "attachments:write", "exports:create"];
  for (const scope of [...writes, `customers:read ${writes[2]}`, "customers:read everything", "customers", "*", "", " ", undefined, "CUSTOMERS:READ", "customers:read,refunds:write"]) {
    const { status, json } = await ask(key, scope);
    assert.deepEqual([status, json.code, json.access_token], [400, "invalid_scope", undefined], String(scope));
  }
  assert.equal((await ask(key, "invoices:read customers:read")).json.scope, "invoices:read customers:read"); // control
});

test("only the right ID with the right key gets a token, and every refusal looks the same", async () => {
  const [key, other] = [await world.addKey(a, ["invoices:read"]), await world.addKey(b, ["invoices:read"])];
  const revoked = await world.addKey(a, ["invoices:read"]);
  await revoke(revoked.id);
  const expired = await world.addKey(a, ["invoices:read"], { expiresInDays: 1 });
  await world.db.inspect("UPDATE api_keys SET expires_at = now() WHERE public_id = $1", [expired.id]);
  world.logs.length = 0;
  const form = { grant_type: "client_credentials", scope: "invoices:read" };
  for (const [name, headers] of Object.entries({
    "no credentials": { authorization: "" }, "not Basic": { authorization: `Bearer ${key.key}` }, rubbish: { authorization: "Basic %%%" },
    "another key": { authorization: `Basic ${btoa(`${key.id}:${other.key}`)}` }, "a changed key": { authorization: `Basic ${btoa(`${key.id}:${key.key.slice(0, -1)}x`)}` },
    "the prefix": { authorization: `Basic ${btoa(`${key.id}:${key.prefix}`)}` }, "no ID": { authorization: `Basic ${btoa(`:${key.key}`)}` },
    "SQL": { authorization: `Basic ${btoa(`${key.id}' OR '1'='1:${key.key}`)}` },
  })) {
    const { status, json } = await world.exchange(key, form, headers);
    assert.deepEqual([status, json.code, json.message], [401, "unauthorized", "Sign in to continue."], name);
  }
  for (const dead of [revoked, expired]) assert.equal((await ask(dead, "invoices:read")).status, 401);
  assert.ok(!JSON.stringify(world.logs).includes(key.key.slice(13)));
  assert.equal((await ask(key, "invoices:read")).status, 200); // control
});

test("the form is what the contract says", async () => {
  const key = await world.addKey(a, ["invoices:read"]);
  for (const form of [{}, { scope: "invoices:read" }, { grant_type: "password", scope: "invoices:read" }, [["grant_type", "client_credentials"], ["scope", "invoices:read"], ["scope", "refunds:write"]]]) {
    assert.equal((await world.exchange(key, form)).status, 400);
  }
  assert.equal((await world.exchange(key, { grant_type: "client_credentials" }, { "content-type": "application/json" })).status, 400);
});

// --- Tokens ---

const claims = (key, changes = {}) => ({ iss: API_ISSUER, aud: "duebird-api", sub: key.id, scope: "customers:read", iat: seconds(), exp: seconds(300), ...changes });
const sign = (payload, { key = world.signingKey, ...header } = {}) => {
  const { kid } = world.apiTokens.keys.jwks().keys[0];
  return new SignJWT(payload).setProtectedHeader({ alg: "RS256", kid, typ: "at+jwt", ...header }).sign(key);
};

test("only an RS256 token by our key, for this API and in its time is accepted (SC-API-2.2)", async () => {
  const key = await world.addKey(a, ["customers:read"]);
  assert.equal((await customers(await sign(claims(key)))).status, 200); // control: the refusals below mean something
  const b64 = (value) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const { kid } = world.apiTokens.keys.jwks().keys[0];
  const hs256 = `${b64({ alg: "HS256", kid, typ: "at+jwt" })}.${b64(claims(key))}`;
  const pem = createPublicKey(world.signingKey).export({ type: "spki", format: "pem" });
  const forged = {
    "alg none": `${b64({ alg: "none", typ: "at+jwt" })}.${b64(claims(key))}.`,
    "HS256 with the public key": `${hs256}.${createHmac("sha256", pem).update(hs256).digest("base64url")}`,
    "PS256 by our own key": await sign(claims(key), { alg: "PS256" }), "RS512 by our own key": await sign(claims(key), { alg: "RS512" }),
    "another key": await sign(claims(key), { key: (await generateKeyPair("RS256")).privateKey }),
    "another key ID": await sign(claims(key), { kid: "other" }),
    "another audience": await sign(claims(key, { aud: "account" })), "no audience": await sign(claims(key, { aud: undefined })),
    "another issuer": await sign(claims(key, { iss: "https://evil.test" })), "Keycloak's issuer": await sign(claims(key, { iss: world.keycloak.issuer })),
    "expired": await sign(claims(key, { iat: seconds(-900), exp: seconds(-1) })), "no end": await sign(claims(key, { exp: undefined })),
    "no start": await sign(claims(key, { iat: undefined })), "a lifetime of a day": await sign(claims(key, { exp: seconds(86_400) })),
    "another type": await sign(claims(key), { typ: "JWT" }), "no scope": await sign(claims(key, { scope: undefined })), "scopes as a list": await sign(claims(key, { scope: ["customers:read"] })),
    "a person as the subject": await sign(claims(key, { sub: "../../x" })), "a key that isn't there": await sign(claims(key, { sub: "00000000-0000-4000-8000-000000000000" })),
    "signed by Keycloak": await world.keycloak.sign({ claims: claims(key) }),
    "the key itself": key.key,
  };
  for (const [name, token] of Object.entries(forged)) assert.equal((await customers(token)).status, 401, name);
});

test("the list of algorithms holds by itself, whatever the key says about its own", async () => {
  const [{ alg, ...jwk }] = world.apiTokens.keys.jwks().keys;
  const verify = createTokenVerifier(world.keycloak.config, null, { ...world.apiTokens, keys: createLocalJWKSet({ keys: [jwk] }) });
  const payload = claims({ id: "0f8fad5b-d9cb-469f-a165-70867728950e" });
  assert.equal((await verify(await sign(payload))).apiToken, true); // control
  for (const other of ["PS256", "RS384", "RS512"]) await assert.rejects(sign(payload, { alg: other }).then(verify), { code: "ERR_JOSE_ALG_NOT_ALLOWED" }, other);
});

test("a key and an issuer of its own: the API can't be set up to share one", () => {
  assert.notEqual(API_ISSUER, world.keycloak.issuer);
  const again = createApiTokens({ issuer: API_ISSUER, audience: "duebird-api", signingKey: world.signingKey });
  assert.deepEqual(again.keys.jwks(), world.apiTokens.keys.jwks()); // the same ID after a restart
  assert.ok(!("d" in again.keys.jwks().keys[0]));
});

test("a revoked or expired key takes its tokens with it at once", async () => {
  const [key, brief] = [await world.addKey(a, ["customers:read"]), await world.addKey(a, ["customers:read"], { expiresInDays: 1 })];
  const [token, short] = [await world.tokenFor(key), await world.tokenFor(brief)];
  for (const each of [token, short]) assert.equal((await customers(each)).status, 200);
  assert.equal((await revoke(key.id)).status, 204);
  await world.db.inspect("UPDATE api_keys SET expires_at = now() WHERE public_id = $1", [brief.id]);
  for (const each of [token, short]) assert.equal((await customers(each)).status, 401);
  assert.deepEqual(await list(), []);
  assert.equal((await revoke(key.id)).status, 404); // twice
});

test("a token opens one organization, and nothing about the person behind the key", async () => {
  // This person works for both organizations. Their keys still open one each.
  for (const org of [a, b]) await world.join(org.id, org.owner, "both@x.test", "owner");
  const token = await world.tokenFor(await world.addKey(a, ["customers:read"], { as: "both@x.test" }));
  assert.equal((await customers(token)).status, 200);
  assert.equal((await customers(token, b)).status, 404);
  for (const [method, path] of [["GET", "/v1/me"], ["POST", "/v1/invites/accept"]]) {
    const res = await world.call(method, path, { token, body: method === "POST" ? { token: "x".repeat(43) } : undefined });
    assert.deepEqual([res.status, res.json.code], [401, "unauthorized"], path);
  }
});

test("what a token does is logged with its key and the person who made that", async () => {
  const key = await world.addKey(a, ["customers:write"]);
  const token = await world.tokenFor(key);
  world.logs.length = 0;
  assert.equal((await world.call("POST", `/v1/orgs/${a.id}/customers`, { token, body: { name: "By key" } })).status, 201);
  const [used, created] = ["api_key.used", "customer.created"].map((name) => world.logs.find(({ event }) => event === name));
  assert.deepEqual([used.apiKeyId, used.operation, used.requestId], [key.id, "createCustomer", created.requestId]);
  const { json: { user } } = await world.call("GET", "/v1/me", { token: owner });
  assert.equal(created.actor, user.id);
});

// --- When the person behind a key leaves ---

test("removing a member revokes the keys they created, and nobody else's (SC-ORG-3.2, AB-07)", async () => {
  const member = await world.join(a.id, a.owner, "leaver@x.test", "owner");
  const [theirs, mine] = [await world.addKey(a, ["customers:read"], { as: "leaver@x.test" }), await world.addKey(a, ["customers:read"])];
  const [gone, stays] = [await world.tokenFor(theirs), await world.tokenFor(mine)];
  assert.equal((await world.call("DELETE", `/v1/orgs/${a.id}/members/${member.id}`, { token: owner })).status, 204);
  assert.deepEqual([(await customers(gone)).status, (await customers(stays)).status], [401, 200]);
  assert.deepEqual((await list()).map(({ id }) => id), [mine.id]);
  await world.until(() => world.mail.some(({ change }) => /1 API key they created no longer works/.test(change)), "notice");
});

test("demoting an owner revokes their keys, except those the acting owner keeps (SC-ORG-3.3, AB-63)", async () => {
  const member = await world.join(a.id, a.owner, "former@x.test", "owner");
  const [kept, dropped] = [await world.addKey(a, ["customers:read"], { as: "former@x.test" }), await world.addKey(a, ["customers:read"], { as: "former@x.test" })];
  const mine = await world.addKey(a, ["customers:read"]);
  const foreign = await world.addKey(b, ["customers:read"]);
  const change = (body) => world.call("PATCH", `/v1/orgs/${a.id}/members/${member.id}`, { token: owner, body });
  // Someone else's key can't be named, wherever it stands in the list.
  for (const other of [mine.id, foreign.id, member.id]) {
    for (const keepApiKeyIds of [[other], [kept.id, other], [other, kept.id]]) assert.equal((await change({ role: "viewer", keepApiKeyIds })).status, 400);
  }
  assert.equal((await list()).length, 3);
  assert.equal((await change({ role: "viewer", keepApiKeyIds: [kept.id] })).status, 200);
  assert.deepEqual((await list()).map(({ id }) => id).sort(), [kept.id, mine.id].sort());
  assert.equal((await customers(await world.tokenFor(kept))).status, 200);
  assert.equal((await ask(dropped, "customers:read")).status, 401);
  assert.equal((await list(b)).length, 1);
});
