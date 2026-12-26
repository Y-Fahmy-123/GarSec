// Sign-ins through an organization's own provider stay in that organization.
// TC-SSO-1.1 to 1.6 (T-IDN-03, T-IDN-04, T-IDN-20 to 22, T-IDN-26). What
// Keycloak must do is in test/e2e/keycloak.e2e.js.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { createPublicClient, OutboundError } from "../../src/http/safe-client.js";
import { seconds } from "../support/keycloak.js";
import { samlSettings, startWorld } from "../support/world.js";

const ISSUER = "https://login.nile-sso.test";
const metadata = {
  issuer: ISSUER, authorization_endpoint: `${ISSUER}/auth`, token_endpoint: `${ISSUER}/token`, jwks_uri: `${ISSUER}/keys`,
};
let world, a, b, discovery;
const checked = [];
before(async () => {
  world = await startWorld({ publicHttp: {
    get: async (url) => { if (discovery instanceof Error) throw discovery; checked.push(url); return discovery; },
    check: async (url) => { checked.push(url); if (/^https:\/\/internal\./.test(url)) throw new OutboundError("address_refused"); },
  } });
  ({ a, b } = await world.populate());
  await world.enableSso(a.id, a.owner, "nile.test");
  await world.enableSso(b.id, b.owner, "books.test");
});
after(() => world.close());

const get = (path, token) => world.call("GET", path, { token });
const organizationsOf = async (token) => (await get("/v1/me", token)).json.memberships?.map(({ orgId }) => orgId);
const fresh = (email) => world.signIn(email, { mfaAge: 5 });

test("a provider's session opens its own organization and no other (TC-SSO-1.4)", async () => {
  assert.deepEqual(await organizationsOf(await world.signIn("mona@books.test")), [a.id, b.id]); // control: she's in both
  const token = await world.signInThrough(b.id, "mona@books.test");
  assert.deepEqual(await organizationsOf(token), [b.id]);
  assert.equal((await get(`/v1/orgs/${b.id}`, token)).status, 200);
  for (const path of ["", "/members", "/sso"]) assert.equal((await get(`/v1/orgs/${a.id}${path}`, token)).status, 404);
});

test("the provider can claim any email, but only its verified domains count (TC-SSO-1.1)", async () => {
  // Nile's administrator makes Nile's provider say these people signed in.
  for (const email of [b.owner, "mona@books.test", "owner@sub.nile.test", "owner@nile.test.evil.test"]) {
    assert.equal((await get("/v1/me", await world.signInThrough(a.id, email))).status, 401, email);
  }
  assert.equal((await get("/v1/me", await world.signInThrough(a.id, a.accountant))).status, 200); // control
  // Someone in the domain who isn't a member gets nothing either.
  const stranger = await world.signInThrough(a.id, "stranger@nile.test");
  assert.equal((await get("/v1/me", stranger)).status, 401);
  assert.equal((await get(`/v1/orgs/${a.id}`, stranger)).status, 404);
});

test("the same subject at two providers is two people, and nothing is linked", async () => {
  const subject = "33333333-3333-4333-8333-333333333333";
  await get("/v1/me", await world.signInThrough(a.id, a.viewer, { subject }));
  await get("/v1/me", await world.signInThrough(b.id, "mona@books.test", { subject }));
  const rows = await world.db.inspect("SELECT o.public_id, u.email FROM user_identities i JOIN users u ON u.id = i.user_id JOIN organizations o ON o.id = i.organization_id WHERE i.subject = $1 ORDER BY o.id", [subject]);
  assert.deepEqual(rows, [{ public_id: a.id, email: a.viewer }, { public_id: b.id, email: "mona@books.test" }]);
  // The subject of a provider's session is nobody in the direct realm.
  assert.equal((await get("/v1/me", await world.keycloak.sign({ claims: { sub: subject, email: a.viewer } }))).status, 401);
});

test("the token must name the provider, and one that belongs to an organization", async () => {
  for (const identity_provider of [undefined, "", b.id, "org-", `org-${a.id}x`, "org-00000000-0000-4000-8000-000000000000", ["org"]]) {
    assert.equal((await get("/v1/me", await world.signInThrough(a.id, a.accountant, { identity_provider }))).status, 401, String(identity_provider));
  }
  // The two realms' keys and claims can't be mixed.
  const forged = { realm: "duebird", claims: { sub: "x", email: a.owner, iss: world.keycloak.config.sso.issuer, identity_provider: `org-${a.id}` } };
  assert.equal((await get("/v1/me", await world.keycloak.sign(forged))).status, 401);
});

test("a provider can't vouch for MFA, so it can't change how people sign in", async () => {
  const token = await world.signInThrough(a.id, a.owner, { acr: "mfa" });
  assert.equal((await get(`/v1/orgs/${a.id}/sso`, token)).status, 200); // control: it is the owner's session
  const res = await world.call("PUT", `/v1/orgs/${a.id}/sso`, { token, body: samlSettings() });
  assert.deepEqual([res.status, res.json.code], [401, "mfa_required"]);
});

test("someone new joins by invite through their organization's provider, and only there", async () => {
  const invited = await world.invite(a.id, a.owner, "joiner@nile.test", "viewer");
  const elsewhere = await world.invite(b.id, b.owner, "joiner@nile.test", "owner");
  const session = await world.signInThrough(a.id, "joiner@nile.test");
  const accept = (token) => world.call("POST", "/v1/invites/accept", { token: session, body: { token } });
  assert.equal((await accept(elsewhere.token)).status, 404); // another organization's invite
  assert.equal((await accept(invited.token)).status, 200);
  assert.deepEqual(await organizationsOf(session), [a.id]);
  // Their direct account, if they make one, is someone else (never linked).
  assert.equal((await get("/v1/me", await world.signIn("joiner@nile.test"))).status, 401);
});

test("removal ends a provider's session too", async () => {
  const email = "gone@nile.test";
  const member = await world.join(a.id, a.owner, email, "viewer");
  const token = await world.signInThrough(a.id, email, { subject: "gone-sso", at: seconds(-60) });
  assert.equal((await get(`/v1/orgs/${a.id}`, token)).status, 200);
  await world.call("DELETE", `/v1/orgs/${a.id}/members/${member.id}`, { token: await fresh(a.owner) });
  assert.equal((await get(`/v1/orgs/${a.id}`, token)).status, 401);
  await world.until(() => world.keycloak.signedOut.some(([realm, id]) => realm === "duebird-sso" && id === "gone-sso"), "sign-out at Keycloak");
});

test("enforced single sign-on closes the organization to direct sign-ins from its domain (TC-SSO-1.6)", async () => {
  await world.enableSso(b.id, b.owner, "books.test", { enforced: true });
  try {
    const direct = await world.signIn("mona@books.test");
    assert.deepEqual(await organizationsOf(direct), [a.id]);
    assert.equal((await get(`/v1/orgs/${b.id}`, direct)).status, 404);
    assert.deepEqual(await organizationsOf(await world.signInThrough(b.id, "mona@books.test")), [b.id]);
    // Outside the domain, such as an external accountant: not affected.
    assert.deepEqual(await organizationsOf(await world.signIn(b.accountant)), [b.id]);
  } finally {
    await world.enableSso(b.id, b.owner, "books.test");
  }
});

test("a domain needs its DNS record, and one organization holds it at a time (TC-SSO-1.5)", async () => {
  const token = await fresh(b.owner);
  const { json: added } = await world.call("POST", `/v1/orgs/${b.id}/sso/domains`, { token, body: { domain: "NILE.test" } });
  assert.deepEqual([added.domain, added.status], ["nile.test", "pending"]);
  const verify = () => world.call("POST", `/v1/orgs/${b.id}/sso/domains/${added.id}/verify`, { token });
  assert.equal((await verify()).json.status, "pending"); // the record there is Nile's
  const record = world.dns.get("_duebird.nile.test");
  world.dns.set("_duebird.nile.test", /"(.+)"/.exec(added.txtRecord)[1]);
  const taken = await verify();
  assert.deepEqual([taken.status, taken.json.code], [400, "domain_unavailable"]);
  world.dns.set("_duebird.nile.test", record);
  assert.equal((await get("/v1/me", await world.signInThrough(b.id, a.accountant))).status, 401);
});

test("a domain is checked again after a week, and sign-in stops if the record is gone", async () => {
  const name = "_duebird.books.test";
  const record = world.dns.get(name);
  const age = () => world.db.inspect("UPDATE sso_domains SET checked_at = now() - interval '8 days' WHERE domain = 'books.test'");
  const signIn = async () => (await get("/v1/me", await world.signInThrough(b.id, "mona@books.test"))).status;
  await age();
  assert.equal(await signIn(), 200); // still there: checked and renewed
  await age();
  world.dns.set(name, Object.assign(new Error("dns is down"), { code: "ESERVFAIL" }));
  assert.equal(await signIn(), 503); // nobody knows: refused, and nothing is changed
  world.dns.delete(name);
  assert.equal(await signIn(), 401);
  world.dns.set(name, record);
  assert.equal(await signIn(), 401); // an owner has to verify it again
  await world.enableSso(b.id, b.owner, "books.test");
  assert.equal(await signIn(), 200);
});

const oidc = (extra) => ({ issuer: ISSUER, clientId: "duebird", clientSecret: "PLACEHOLDER-client-secret", ...extra });
const put = async (body) => world.call("PUT", `/v1/orgs/${a.id}/sso`, { token: await fresh(a.owner), body });

test("an OIDC provider is set up from its checked metadata, and the secret never comes back (TC-SSO-1.3)", async () => {
  discovery = { status: 200, text: JSON.stringify(metadata) };
  checked.length = 0;
  const saved = await put(oidc());
  assert.equal(saved.status, 200, saved.text);
  assert.deepEqual(checked, [`${ISSUER}/.well-known/openid-configuration`, metadata.authorization_endpoint, metadata.token_endpoint, metadata.jwks_uri]);
  const provider = world.keycloak.providers.get(`org-${a.id}`);
  assert.equal(provider.trustEmail, false);
  assert.equal(provider.firstBrokerLoginFlowAlias, "sso-never-link");
  assert.deepEqual([provider.config.validateSignature, provider.config.issuer, provider.config.syncMode], ["true", ISSUER, "FORCE"]);
  assert.equal(provider.config.clientSecret, "PLACEHOLDER-client-secret"); // control: Keycloak has it
  const everything = [saved.text, (await get(`/v1/orgs/${a.id}/sso`, await world.signIn(a.owner))).text,
    JSON.stringify(world.logs), JSON.stringify(world.mail), JSON.stringify(await world.db.inspect("SELECT * FROM sso_configs"))];
  for (const text of everything) assert.ok(!text.includes("PLACEHOLDER-client-secret"));
  await world.mailTo(a.owner, "ownerNotice");
});

test("a new secret keeps people's identities; a new issuer drops them", async () => {
  const count = async () => (await world.db.inspect("SELECT 1 FROM user_identities i JOIN organizations o ON o.id = i.organization_id WHERE o.public_id = $1", [a.id])).length;
  const template = () => world.keycloak.providers.get(`org-${a.id}`).mappers[0].config.template;
  await get("/v1/me", await world.signInThrough(a.id, a.accountant));
  const [before, version] = [await count(), template()];
  assert.ok(before > 0);
  await put(oidc({ clientSecret: "PLACEHOLDER-rotated" }));
  assert.deepEqual([await count(), template()], [before, version]);
  await put(samlSettings());
  assert.equal(await count(), 0);
  assert.notEqual(template(), version);
});

test("provider addresses inside Duebird's network are refused, all with one answer (T-IDN-21)", async () => {
  const providerBefore = JSON.stringify(world.keycloak.providers.get(`org-${a.id}`));
  const answers = [];
  for (const broken of [
    { status: 200, text: JSON.stringify({ ...metadata, token_endpoint: "https://internal.nile.test/token" }) },
    { status: 200, text: JSON.stringify({ ...metadata, jwks_uri: undefined }) && JSON.stringify({ ...metadata, issuer: "https://other.test" }) },
    { status: 404, text: "" }, { status: 200, text: "<html>" }, { status: 200, text: "null" },
    new OutboundError("address_refused"), new OutboundError("timeout"), new OutboundError("redirect_refused"),
  ]) {
    discovery = broken;
    answers.push(await put(oidc()));
  }
  for (const { status, json } of answers) assert.deepEqual([status, json.code, json.message], [400, "bad_request", "The request is not valid."]);
  assert.equal(JSON.stringify(world.keycloak.providers.get(`org-${a.id}`)), providerBefore);
});

test("the client for customers' addresses reaches public HTTPS only", async () => {
  const lookup = (address) => (_host, options, callback) => callback(null, [{ address, family: 4 }]);
  const client = createPublicClient({ lookup: lookup("10.0.0.5") });
  const refused = [
    ["http://idp.test/x", "https_required"], ["https://idp.test:8443/x", "https_required"], ["https://u:p@idp.test/", "credentials_in_url"],
    ["https://127.0.0.1/", "address_refused"], ["https://[::ffff:169.254.169.254]/", "address_refused"], ["https://idp.test/x", "address_refused"], ["nonsense", "invalid_url"], [undefined, "invalid_url"],
  ];
  for (const [url, code] of refused) {
    await assert.rejects(client.check(url), { code }, `check ${url}`);
    await assert.rejects(client.get(url), (error) => error instanceof OutboundError, `get ${url}`);
  }
  await createPublicClient({ lookup: lookup("93.184.215.14") }).check("https://idp.test/x"); // control
});

test("SAML settings need a real certificate and an HTTPS address, and assertions must be signed", async () => {
  for (const bad of [{ certificate: "nope" }, { signOnUrl: "http://idp.example/sso" }, { signOnUrl: "javascript:alert(1)" }, { clientSecret: "x" }]) {
    assert.equal((await put(samlSettings(bad))).status, 400, JSON.stringify(bad));
  }
  assert.equal((await put(samlSettings())).status, 200);
  const { config } = world.keycloak.providers.get(`org-${a.id}`);
  assert.deepEqual([config.validateSignature, config.wantAssertionsSigned], ["true", "true"]);
});
