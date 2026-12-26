// The whole slice against real PostgreSQL, Redis, Keycloak and Mailpit
// (app/compose.yaml). Not part of `make test`, which needs no containers; run it
// with `make e2e`.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { createHash, randomBytes, randomInt } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";

const { API_PORT = 8080, KEYCLOAK_PORT = 8081, MAILPIT_PORT = 8025, KEYCLOAK_ADMIN_PASSWORD } = process.env;
const api = `http://127.0.0.1:${API_PORT}`;
const keycloak = `http://localhost:${KEYCLOAK_PORT}`;
const mailpit = `http://127.0.0.1:${MAILPIT_PORT}`;
const realm = `${keycloak}/realms/duebird/protocol/openid-connect`;
const REDIRECT = "http://localhost/e2e-callback";

const unique = randomBytes(4).toString("hex");
const clientId = `e2e-${unique}`;
// A new client address per run, as the edge proxy would report it, so limits
// from the last run don't count.
const address = () => `10.${randomInt(256)}.${randomInt(256)}.${randomInt(1, 255)}`;
const runAddress = address();

const person = (name) => ({
  organizationName: `${name} ${unique}`, email: `${name}-${unique}@example.test`,
  displayName: name, password: randomBytes(12).toString("hex"),
});

async function call(method, path, { body, token, ip = runAddress } = {}) {
  const res = await fetch(api + path, {
    method,
    headers: {
      "x-forwarded-for": ip,
      ...(body && { "content-type": "application/json" }), ...(token && { authorization: `Bearer ${token}` }),
    },
    body: body && JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, headers: res.headers, text, json: text ? JSON.parse(text) : undefined };
}
const signUp = (body, ip) => call("POST", "/v1/organizations", { body, ip });

// The test-only client. It's created for the run and removed after it, so it's
// never in the realm file that other environments import.
let clientUrl;
async function admin(method, url, body) {
  const signIn = await fetch(`${keycloak}/realms/master/protocol/openid-connect/token`, {
    method: "POST",
    body: new URLSearchParams({ grant_type: "password", client_id: "admin-cli", username: "admin", password: KEYCLOAK_ADMIN_PASSWORD }),
  });
  const { access_token: token } = await signIn.json();
  const res = await fetch(url, {
    method, headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: body && JSON.stringify(body),
  });
  assert.ok(res.ok, `${method} ${url} -> ${res.status}`);
  return res;
}
before(async () => {
  const res = await admin("POST", `${keycloak}/admin/realms/duebird/clients`, {
    clientId, publicClient: true, standardFlowEnabled: true, directAccessGrantsEnabled: false, redirectUris: [REDIRECT],
    attributes: { "pkce.code.challenge.method": "S256" },
    protocolMappers: [{
      name: "audience", protocol: "openid-connect", protocolMapper: "oidc-audience-mapper",
      config: { "included.custom.audience": "duebird-api", "access.token.claim": "true" },
    }],
  });
  clientUrl = res.headers.get("location");
});
after(() => clientUrl && admin("DELETE", clientUrl));

// A browser with its own cookies, as far as Keycloak's pages need one.
function browser() {
  const cookies = new Map();
  return async function open(url, form) {
    for (let hop = 0; hop < 10; hop += 1) {
      const res = await fetch(url, {
        method: form ? "POST" : "GET", body: form && new URLSearchParams(form), redirect: "manual",
        headers: { cookie: [...cookies].map(([name, value]) => `${name}=${value}`).join("; ") },
      });
      for (const cookie of res.headers.getSetCookie()) {
        const [, name, value] = /^([^=]+)=([^;]*)/.exec(cookie);
        cookies.set(name, value);
      }
      const location = res.headers.get("location");
      if (!location) return { url, page: await res.text() };
      url = new URL(location, url).href;
      form = undefined;
      if (url.startsWith(REDIRECT)) return { url, code: new URL(url).searchParams.get("code") };
    }
    throw new Error("too many redirects");
  };
}

// Authorization code flow with PKCE. Resolves to { token } or to the page
// Keycloak stopped at.
async function signIn({ email, password }) {
  const open = browser();
  const verifier = randomBytes(32).toString("base64url");
  const { page } = await open(`${realm}/auth?${new URLSearchParams({
    client_id: clientId, response_type: "code", scope: "openid", redirect_uri: REDIRECT, state: unique,
    code_challenge: createHash("sha256").update(verifier).digest("base64url"), code_challenge_method: "S256",
  })}`);
  const action = /<form[^>]*action="([^"]+)"/.exec(page)[1].replaceAll("&amp;", "&");
  const result = await open(action, { username: email, password });
  if (!result.code) return { page: result.page };
  const res = await fetch(`${realm}/token`, {
    method: "POST",
    body: new URLSearchParams({
      grant_type: "authorization_code", client_id: clientId, code: result.code, redirect_uri: REDIRECT, code_verifier: verifier,
    }),
  });
  const body = await res.json();
  assert.equal(res.status, 200, JSON.stringify(body));
  return { token: body.access_token, expiresIn: body.expires_in };
}

const inbox = async (email) =>
  (await (await fetch(`${mailpit}/api/v1/search?query=${encodeURIComponent(`to:"${email}"`)}`)).json()).messages;

async function verificationLink(email) {
  for (let i = 0; i < 50; i += 1) {
    const [message] = await inbox(email);
    if (message) {
      const { Text } = await (await fetch(`${mailpit}/api/v1/message/${message.ID}`)).json();
      return /https?:\/\/\S+action-token\S+/.exec(Text)[0];
    }
    await sleep(200);
  }
  throw new Error(`no email for ${email}`);
}

async function verify(email) {
  const open = browser();
  const { url, page } = await open(await verificationLink(email));
  // Opened without a session, Keycloak asks for a click before it verifies.
  const proceed = /<a[^>]*href="([^"]*action-token[^"]*)"/.exec(page);
  if (proceed) await open(new URL(proceed[1].replaceAll("&amp;", "&"), url).href);
}

const owners = [person("nile"), person("delta")];

test("an owner can't sign in until the emailed link is used, then sees only their own organization", async () => {
  for (const owner of owners) {
    assert.equal((await signUp(owner)).status, 202);
    const early = await signIn(owner);
    assert.equal(early.token, undefined);
    assert.match(early.page, /verify your email/i);

    await verify(owner.email);
    const { token, expiresIn } = await signIn(owner);
    assert.ok(token, "signed in after verifying");
    assert.ok(expiresIn <= 900);
    const me = await call("GET", "/v1/me", { token });
    assert.equal(me.status, 200, me.text);
    assert.equal(me.json.email, owner.email);
    assert.deepEqual(me.json.memberships.map((m) => [m.orgName, m.role]), [[owner.organizationName, "owner"]]);

    // The same real token with its signature damaged.
    const [head, claims, signature] = token.split(".");
    const damaged = [head, claims, (signature[0] === "A" ? "B" : "A") + signature.slice(1)].join(".");
    assert.equal((await call("GET", "/v1/me", { token: damaged })).status, 401);
  }
});

test("neither signup nor Keycloak's sign-in page reveals who has an account", async () => {
  const [owner] = owners;
  const mailBefore = (await inbox(owner.email)).length;
  const repeat = await signUp({ ...owner, password: randomBytes(12).toString("hex") });
  assert.deepEqual([repeat.status, repeat.text], [202, ""]);
  assert.ok((await signIn(owner)).token, "the first password still stands");
  assert.equal((await inbox(owner.email)).length, mailBefore);

  const refusal = async (email) => {
    const { token, page } = await signIn({ email, password: "not the password" });
    assert.equal(token, undefined);
    // The first words of the form's error, without its markup.
    const error = page.slice(page.search(/id="input-error(?!-client)/)).replace(/^[^>]*>/, "");
    return error.replace(/<[^>]*>/g, " ").trim().split(/\s{2,}/)[0];
  };
  const wrong = await refusal(owner.email);
  assert.match(wrong, /invalid/i);
  assert.equal(await refusal(`nobody-${unique}@example.test`), wrong);

  // TC-AUTH-1.1: after repeated failures even the right password is refused.
  for (let i = 0; i < 6; i += 1) assert.equal(await refusal(owner.email), wrong);
  assert.equal((await signIn(owner)).token, undefined);
});

test("the password grant is closed, and the login route is gone", async () => {
  const [, owner] = owners;
  const res = await fetch(`${realm}/token`, {
    method: "POST",
    body: new URLSearchParams({ grant_type: "password", client_id: clientId, username: owner.email, password: owner.password }),
  });
  assert.equal((await res.json()).error, "unauthorized_client");
  assert.equal((await call("POST", "/v1/auth/login", { body: { email: owner.email, password: owner.password } })).status, 404);
});

test("Redis enforces the limit across parallel requests, per client", async () => {
  const [flooder, bystander] = [address(), address()];
  const answers = await Promise.all(Array.from({ length: 15 }, () => signUp({}, flooder)));
  assert.equal(answers.filter((res) => res.status === 400).length, 10);
  const limited = answers.filter((res) => res.status === 429);
  assert.equal(limited.length, 5);
  for (const res of limited) assert.ok(Number(res.headers.get("retry-after")) >= 1 && Number(res.headers.get("retry-after")) <= 60);
  assert.equal((await signUp({}, bystander)).status, 400);
});
