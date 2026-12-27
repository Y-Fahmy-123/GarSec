// The whole of sprint 1 against real PostgreSQL, Redis, Keycloak and Mailpit
// (app/compose.yaml, or a cluster: see support/environment.js). Not part of
// `make test`, which needs no containers; run it with `make e2e`.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { setTimeout as sleep } from "node:timers/promises";
import { authenticatorApp, claimsOf, createBrowser, withLink, withPassword } from "../support/browser.js";
import { address, admin, AUTH, AUTH_INTERNAL, call, createUser, findUser, inbox, mailed, password, sql, unique, via } from "../support/environment.js";

const person = (name, domain = "example.test") => ({ email: `${name}-${unique}@${domain}`, password: password() });
const api = (method, path, { token, body, ip = address() } = {}) => call(method, path, { token, body, ip });
const me = async (token) => (await api("GET", "/v1/me", { token })).json;
const LINK_TOKEN = /#token=([\w-]{43})/;

// Signs up, verifies, and chooses a password through Keycloak's own page.
async function foundOrganization(owner, organizationName) {
  assert.equal((await api("POST", "/v1/signup", { body: { email: owner.email, organizationName } })).status, 202);
  assert.equal(await findUser("duebird", owner.email), undefined, "no account before the email is verified");
  const verified = await api("POST", "/v1/signup/verify", { body: { token: await mailed(owner.email, LINK_TOKEN) } });
  assert.equal(verified.status, 201, verified.text);
  const browser = createBrowser();
  let page = await browser.open(await mailed(owner.email, /https?:\/\/\S+action-token\S+/));
  const proceed = /<a[^>]*href="([^"]*action-token[^"]*)"/.exec(page.page);
  if (proceed) page = await browser.open(new URL(proceed[1].replaceAll("&amp;", "&"), page.url).href);
  await browser.submit(page, { "password-new": owner.password, "password-confirm": owner.password });
  return verified.json;
}

async function invite(org, token, { email }, role) {
  const res = await api("POST", `/v1/orgs/${org.id}/invites`, { token, body: { email, role } });
  assert.equal(res.status, 201, res.text);
  return mailed(email, LINK_TOKEN, { after: 0 });
}

// Joins the way a new colleague would: no password, a sign-in link, then accept.
async function join(org, ownerToken, someone, role) {
  const inviteToken = await invite(org, ownerToken, someone, role);
  const { token } = await withLink(someone.email);
  const res = await api("POST", "/v1/invites/accept", { token, body: { token: inviteToken } });
  assert.equal(res.status, 200, res.text);
  return { token, member: res.json };
}

// An owner's session with a fresh MFA check: sets up an authenticator app first.
async function withMfa(owner) {
  const browser = createBrowser();
  const page = await browser.submit(await browser.start({ acr: "mfa" }), { username: owner.email, password: owner.password });
  const app = authenticatorApp(/name="totpSecret" value="([^"]+)"/.exec(page.page)[1]);
  await browser.submit(page, { totp: await app(), userLabel: "e2e" });
  const { token } = await withPassword(owner, { app });
  assert.equal(claimsOf(token).acr, "mfa");
  return token;
}

const nileOwner = person("nile");
const deltaOwner = person("delta");
const mona = person("mona", `books-${unique}.test`);
const [accountant, viewer, removed, target] = ["accountant", "viewer", "removed", "target"].map((name) => person(name));
let a, b, tokens;

before(async () => {
  [a, b] = await Promise.all([foundOrganization(nileOwner, `Nile ${unique}`), foundOrganization(deltaOwner, `Delta ${unique}`)]);
  const [owner, ownerB] = await Promise.all([withMfa(nileOwner), withMfa(deltaOwner)]);
  tokens = { owner, owner_of_other_org: ownerB };
  const [one, two, gone, moved, monaA] = await Promise.all([
    join(a, owner, accountant, "accountant"), join(a, owner, viewer, "viewer"), join(a, owner, removed, "viewer"),
    join(a, owner, target, "viewer"), join(a, owner, mona, "accountant"),
  ]);
  const again = await invite2(b, ownerB, mona, "accountant", monaA.token);
  Object.assign(tokens, { accountant: one.token, viewer: two.token, removed_member: gone.token, mona: monaA.token });
  a.members = { target: moved.member, removed: gone.member };
  b.members = { mona: again };
});

async function invite2(org, ownerToken, { email }, role, token) {
  const seen = (await inbox(email)).length;
  assert.equal((await api("POST", `/v1/orgs/${org.id}/invites`, { token: ownerToken, body: { email, role } })).status, 201);
  const res = await api("POST", "/v1/invites/accept", { token, body: { token: await mailed(email, LINK_TOKEN, { after: seen }) } });
  assert.equal(res.status, 200, res.text);
  return res.json;
}

test("signup, verification, a password, and the owner sees their organization", async () => {
  const token = tokens.owner;
  const { exp, iat } = claimsOf(token);
  assert.ok(exp - iat <= 900);
  const answer = await me(token);
  assert.equal(answer.email, nileOwner.email);
  assert.deepEqual(answer.memberships, [{ orgId: a.id, orgName: `Nile ${unique}`, role: "owner" }]);
  const [head, claims, signature] = token.split(".");
  const damaged = [head, claims, (signature[0] === "A" ? "B" : "A") + signature.slice(1)].join(".");
  assert.equal((await api("GET", "/v1/me", { token: damaged })).status, 401);
});

test("signup answers the same for a known email, and a stranger's signup gives them nothing", async () => {
  const seen = (await inbox(nileOwner.email)).length;
  const known = await api("POST", "/v1/signup", { body: { email: nileOwner.email, organizationName: "Squatter" } });
  const unknown = await api("POST", "/v1/signup", { body: { email: person("fresh").email, organizationName: "Squatter" } });
  assert.deepEqual([known.status, known.text], [unknown.status, unknown.text]);
  // Two uses of one link at the same time, against the real database.
  const token = await mailed(nileOwner.email, LINK_TOKEN, { after: seen });
  const answers = await Promise.all([1, 2, 3].map(() => api("POST", "/v1/signup/verify", { body: { token } })));
  assert.deepEqual(answers.map(({ status }) => status).sort(), [201, 404, 404]);
});

test("one person works in two organizations", async () => {
  assert.deepEqual((await me(tokens.mona)).memberships.map(({ orgId, role }) => [orgId, role]).sort(), [[a.id, "accountant"], [b.id, "accountant"]].sort());
});

test("two owners can't both leave (real row locks)", async () => {
  const [first, second] = [person("first"), person("second")];
  const org = await foundOrganization(first, `Pair ${unique}`);
  const firstToken = await withMfa(first);
  const { token: secondToken, member } = await join(org, firstToken, second, "owner");
  const members = (await api("GET", `/v1/orgs/${org.id}/members`, { token: firstToken })).json;
  const other = members.find(({ email }) => email === first.email);
  const answers = await Promise.all([
    api("DELETE", `/v1/orgs/${org.id}/members/${member.id}`, { token: firstToken }),
    api("DELETE", `/v1/orgs/${org.id}/members/${other.id}`, { token: secondToken }),
  ]);
  assert.equal(answers.filter(({ status }) => status === 204).length, 1, answers.map(({ status }) => status).join());
});

// --- Single sign-on: a realm on the same Keycloak plays the organizations' providers ---

const PROVIDER = `e2e-tenant-${unique}`;
const ssoIssuer = `${AUTH}/realms/duebird-sso`;
const domain = mona.email.split("@")[1];
after(async () => {
  for (const org of [a, b]) if (org) await admin("DELETE", `/duebird-sso/identity-provider/instances/org-${org.id}`, undefined, { allow: [404] });
  await admin("DELETE", `/${PROVIDER}`, undefined, { allow: [404] });
});

// In the test nobody can publish DNS records, so that one step is done in SQL.
// The lookup itself runs for real first, and finds nothing.
async function verifyDomain(org, token) {
  const added = await api("POST", `/v1/orgs/${org.id}/sso/domains`, { token, body: { domain } });
  assert.equal(added.status, 201, added.text);
  const check = () => api("POST", `/v1/orgs/${org.id}/sso/domains/${added.json.id}/verify`, { token });
  assert.deepEqual((await check()).json.status, "pending");
  sql(`UPDATE sso_domains SET status = 'verified', checked_at = now() WHERE public_id = '${added.json.id}'`);
  return added.json;
}

async function throughProvider(org, { email, password: value }) {
  const browser = createBrowser();
  let page = await browser.start({ realm: "duebird-sso", hint: `org-${org.id}` });
  for (let step = 0; step < 6 && !page.code; step += 1) {
    if (/name="(SAMLRequest|SAMLResponse)"/i.test(page.page)) page = await browser.submit(page);
    else if (/name="password"/.test(page.page)) page = await browser.submit(page, { username: email, password: value });
    else break;
  }
  return browser.finish(page, "duebird-sso");
}

test("a tenant's SAML provider opens that tenant only (TC-SSO-1.1, TC-SSO-1.4)", async () => {
  await admin("POST", "", { realm: PROVIDER, enabled: true, sslRequired: "none" });
  await admin("POST", `/${PROVIDER}/clients`, {
    clientId: ssoIssuer, protocol: "saml", redirectUris: [`${AUTH}/*`], frontchannelLogout: true, fullScopeAllowed: false,
    attributes: {
      "saml.assertion.signature": "true", "saml.server.signature": "true", "saml.client.signature": "false",
      "saml.force.post.binding": "true", "saml_force_name_id_format": "true", "saml_name_id_format": "persistent", "saml.authnstatement": "true",
    },
    protocolMappers: [{
      name: "email", protocol: "saml", protocolMapper: "saml-user-property-mapper",
      config: { "user.attribute": "email", "attribute.name": "email", "attribute.nameformat": "Basic" },
    }],
  });
  const keys = await admin("GET", `/${PROVIDER}/keys`);
  const { certificate } = keys.keys.find(({ algorithm, use }) => algorithm === "RS256" && use === "SIG");
  const pem = `-----BEGIN CERTIFICATE-----\n${certificate.match(/.{1,64}/g).join("\n")}\n-----END CERTIFICATE-----\n`;
  const signOnUrl = `${AUTH}/realms/${PROVIDER}/protocol/saml`;
  const saved = await api("PUT", `/v1/orgs/${b.id}/sso`, {
    token: tokens.owner_of_other_org,
    body: { protocol: "saml", issuer: `${AUTH}/realms/${PROVIDER}`, signOnUrl: signOnUrl.replace(/^http:/, "https:"), certificate: pem },
  });
  assert.equal(saved.status, 200, saved.text);
  if (AUTH.startsWith("http:")) { // compose has no TLS
    const path = `/duebird-sso/identity-provider/instances/org-${b.id}`;
    const provider = await admin("GET", path);
    await admin("PUT", path, { ...provider, config: { ...provider.config, singleSignOnServiceUrl: signOnUrl } });
  }

  // The tenant's administrator can put anyone in their own provider.
  const [atMona, atOwner] = [{ email: mona.email, password: password() }, { email: nileOwner.email, password: password() }];
  for (const someone of [atMona, atOwner]) await createUser(PROVIDER, { firstName: "F", lastName: "L", ...someone });
  const early = await throughProvider(b, atMona);
  assert.equal((await api("GET", "/v1/me", { token: early.token })).status, 401, "the domain isn't verified yet");

  await verifyDomain(b, tokens.owner_of_other_org);
  const { token } = await throughProvider(b, atMona);
  assert.equal(claimsOf(token).identity_provider, `org-${b.id}`);
  assert.deepEqual((await me(token)).memberships.map(({ orgId }) => orgId), [b.id]);
  assert.equal((await api("GET", `/v1/orgs/${b.id}`, { token })).status, 200);
  assert.equal((await api("GET", `/v1/orgs/${a.id}`, { token })).status, 404);
  tokens.sso_session_of_other_org = token;

  const impostor = await throughProvider(b, atOwner);
  assert.equal((await api("GET", "/v1/me", { token: impostor.token })).status, 401, "another domain's email opens nothing");
  assert.equal((await api("GET", `/v1/orgs/${a.id}`, { token: impostor.token })).status, 401);
});

test("an OIDC provider: metadata is read from the internet, and the sign-in stays in the tenant", { skip: process.env.E2E_OFFLINE && "no internet" }, async () => {
  const body = (issuer) => ({ issuer, clientId: "duebird", clientSecret: "test" });
  const put = (settings) => api("PUT", `/v1/orgs/${a.id}/sso`, { token: tokens.owner, body: settings });
  for (const internal of ["https://keycloak/realms/duebird", "https://127.0.0.1/", "https://169.254.169.254/", "https://redis-sessions"]) {
    assert.equal((await put(body(internal))).status, 400, internal);
  }
  const saved = await put(body("https://accounts.google.com"));
  assert.equal(saved.status, 200, saved.text);
  const path = `/duebird-sso/identity-provider/instances/org-${a.id}`;
  const provider = await admin("GET", path);
  assert.equal(provider.config.tokenUrl, "https://oauth2.googleapis.com/token");

  // Point it at the test provider, which has no public address, and sign in.
  await admin("POST", `/${PROVIDER}/clients`, { clientId: "duebird", secret: "test", redirectUris: [`${AUTH}/*`], standardFlowEnabled: true });
  const oidc = `/realms/${PROVIDER}/protocol/openid-connect`;
  await admin("PUT", path, { ...provider, config: {
    ...provider.config, clientSecret: "test", issuer: `${AUTH}/realms/${PROVIDER}`, authorizationUrl: `${AUTH}${oidc}/auth`,
    tokenUrl: `${AUTH_INTERNAL}${oidc}/token`, jwksUrl: `${AUTH_INTERNAL}${oidc}/certs`,
  } });
  const { email } = await findUser(PROVIDER, mona.email);
  const value = password();
  await admin("PUT", `/${PROVIDER}/users/${(await findUser(PROVIDER, email)).id}/reset-password`, { type: "password", value, temporary: false });
  const { token } = await throughProvider(a, { email, password: value });
  assert.equal(claimsOf(token).identity_provider, `org-${a.id}`);
  assert.equal((await api("GET", "/v1/me", { token })).status, 401, "Nile hasn't verified Mona's domain, whatever its provider says");
});

// --- The authorization matrix, with real sessions ---

test("every served operation answers every kind of session as the matrix says", async () => {
  const file = process.env.E2E_MATRIX ?? new URL("../../../../../security/test-plan/authorization-matrix.csv", import.meta.url);
  const [header, ...lines] = (await readFile(file, "utf8")).trim().split(/\r?\n/);
  const matrix = Object.fromEntries(lines.map((line) => {
    const cells = Object.fromEntries(header.split(",").map((name, i) => [name, line.split(",")[i]]));
    return [cells.operation, cells];
  }));
  const leaver = async () => {
    const joined = await join(a, tokens.owner, person(`leaver${Math.random().toString(36).slice(2, 7)}`), "viewer");
    return joined.member.id;
  };
  assert.equal((await api("DELETE", `/v1/orgs/${a.id}/members/${a.members.removed.id}`, { token: tokens.owner })).status, 204);
  // One leaver for the owner's allowed removal; the refused ones never use it up.
  const [spare, spare2] = [await leaver(), await leaver()];
  const added = (await api("POST", `/v1/orgs/${a.id}/sso/domains`, { token: tokens.owner, body: { domain: `m-${unique}.test` } })).json;
  let flip = 0;
  const saml = JSON.parse(JSON.stringify({ protocol: "saml", issuer: `urn:${randomUUID()}`, signOnUrl: "https://idp.example/sso", certificate: await someCertificate() }));
  const requests = {
    getOrg: () => ["", {}], listMembers: () => ["/members", {}], getSso: () => ["/sso", {}],
    updateMember: () => [`/members/${a.members.target.id}`, { role: (flip += 1) % 2 ? "accountant" : "viewer" }],
    removeMember: (persona) => [`/members/${persona === "owner_mfa_11min_old" ? spare2 : spare}`],
    createInvite: () => ["/invites", { email: person(`i${Math.random().toString(36).slice(2, 7)}`).email, role: "viewer" }],
    putSso: () => ["/sso", saml], addSsoDomain: () => ["/sso/domains", { domain: `n-${unique}.test` }],
    verifySsoDomain: () => [`/sso/domains/${added.id}/verify`],
  };
  const personas = ["accountant", "viewer", "owner_of_other_org", "sso_session_of_other_org", "removed_member", "not_signed_in", "owner"];
  if (process.env.E2E_WAIT_FOR_OLD_MFA) {
    // The real thing: this session's MFA check gets old while its token is still valid.
    const wait = claimsOf(tokens.owner).auth_time + 615 - Date.now() / 1000;
    await sleep(Math.max(0, wait) * 1000);
    tokens.owner_mfa_11min_old = tokens.owner;
    personas.splice(0, personas.length, "owner_mfa_11min_old");
  }
  const wrong = [];
  let cells = 0;
  for (const [operation, build] of Object.entries(requests)) {
    for (const persona of personas) {
      const [path, body] = build(persona);
      const { method } = matrix[operation];
      const res = await api(method, `/v1/orgs/${a.id}${path}`, { token: tokens[persona], body: method === "GET" || method === "DELETE" ? undefined : body });
      const got = res.status < 300 ? "allow" : `${res.status}${res.json.code === "mfa_required" ? " mfa_required" : ""}`;
      if (got !== matrix[operation][persona]) wrong.push(`${operation} as ${persona}: ${got}, expected ${matrix[operation][persona]}`);
      cells += 1;
    }
  }
  assert.deepEqual(wrong, []);
  assert.equal(cells, 9 * personas.length);
  console.log(`# ${cells} cells: ${personas.join(", ")}`);
});

async function someCertificate() {
  const { keys } = await admin("GET", "/duebird/keys");
  return `-----BEGIN CERTIFICATE-----\n${keys.find((key) => key.certificate).certificate.match(/.{1,64}/g).join("\n")}\n-----END CERTIFICATE-----\n`;
}

// --- Limits, in the real Redis ---

test("Redis enforces the limit across parallel requests, per client", async () => {
  const [flooder, bystander] = [address(), address()];
  const send = (ip) => api("POST", "/v1/signup", { body: {}, ip });
  const answers = await Promise.all(Array.from({ length: 15 }, () => send(flooder)));
  assert.equal(answers.filter((res) => res.status === 400).length, 10);
  const limited = answers.filter((res) => res.status === 429);
  assert.equal(limited.length, 5);
  for (const res of limited) assert.ok(Number(res.headers.get("retry-after")) >= 1 && Number(res.headers.get("retry-after")) <= 60);
  assert.equal((await send(bystander)).status, 400);
});

test("`standard` counts the person, across addresses", async () => {
  const { token } = await withLink(accountant.email);
  const answers = [];
  for (let i = 0; i < 6; i += 1) {
    answers.push(...await Promise.all(Array.from({ length: 52 }, () => api("GET", "/v1/me", { token }))));
  }
  assert.ok(answers.filter(({ status }) => status === 429).length >= 5);
  assert.ok(answers.filter(({ status }) => status === 200).length >= 250);
  assert.equal((await api("GET", "/v1/me", { token: tokens.viewer })).status, 200);
});

test("the password grant is closed, and the old routes are gone", async () => {
  const res = await fetch(via(`${AUTH}/realms/duebird/protocol/openid-connect/token`), {
    method: "POST", body: new URLSearchParams({ grant_type: "password", client_id: "duebird-spa", username: deltaOwner.email, password: deltaOwner.password }),
  });
  assert.equal((await res.json()).error, "unauthorized_client");
  for (const path of ["/v1/auth/login", "/v1/organizations"]) assert.equal((await api("POST", path, { body: {} })).status, 404);
});

test("Keycloak's sign-in page gives one answer for unknown emails and wrong passwords, and locks", async () => {
  const someone = person("lock");
  await createUser("duebird", someone);
  const refusal = async (email) => {
    const { token, page } = await withPassword({ email, password: "not the password" });
    assert.equal(token, undefined);
    return page.slice(page.search(/id="input-error(?!-client)/)).replace(/^[^>]*>/, "").replace(/<[^>]*>/g, " ").trim().split(/\s{2,}/)[0];
  };
  const wrong = await refusal(someone.email);
  assert.match(wrong, /invalid/i);
  assert.equal(await refusal(person("nobody").email), wrong);
  for (let i = 0; i < 6; i += 1) assert.equal(await refusal(someone.email), wrong);
  assert.equal((await withPassword(someone)).token, undefined); // TC-AUTH-1.1
});
