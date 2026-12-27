// The API wired as in src/index.js, on a test database and a stand-in Keycloak,
// with the people of the test plan: organizations Nile Design (A) and Delta
// Foods (B), each with an owner, an accountant and a viewer, and Mona, an
// accountant in both. Everyone gets in the way real people do.
import { generateKeyPairSync, randomBytes, randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { createApp } from "../../src/app.js";
import { createApiTokens } from "../../src/auth/api-tokens.js";
import { createKeycloak } from "../../src/auth/keycloak.js";
import { createStaffTokenVerifier } from "../../src/auth/staff-tokens.js";
import { createTokenVerifier } from "../../src/auth/tokens.js";
import { signInWays } from "../../src/auth/ways.js";
import { createPublicClient, createSafeClient, OutboundError } from "../../src/http/safe-client.js";
import { createFileStore } from "../../src/files/store.js";
import { createProvider } from "../../src/payments/provider.js";
import { hashToken, newToken } from "../../src/random.js";
import { createMockProvider, sign } from "../../../../thirdparty/payment-provider/server.mjs";
import { startDatabase } from "./database.js";
import { seconds, startKeycloak } from "./keycloak.js";

export const STAFF_ID = "5a5a5a5a-0000-4000-8000-00000000000a";
export const FILES = "https://files.duebird.test";
export const API_ISSUER = "https://api.duebird.test";
export const nile = { organizationName: "Nile Design", email: "owner@nile.test" };
export const delta = { organizationName: "Delta Foods", email: "owner@delta.test" };

// Counts like the Redis store, in memory. test/e2e covers the real one.
export function memoryStore(now = Date.now) {
  const windows = new Map();
  return {
    async hit(key, windowMs) {
      let window = windows.get(key);
      if (!window || window.endsAt <= now()) windows.set(key, window = { count: 0, endsAt: now() + windowMs });
      window.count += 1;
      return { count: window.count, resetMs: window.endsAt - now() };
    },
  };
}

// The same for sessions.
export function memorySessions(now = Date.now) {
  const entries = new Map();
  const live = (key) => { const entry = entries.get(key); return entry && entry.endsAt > now() ? entry : null; };
  return {
    entries,
    get: async (key) => live(key)?.value ?? null,
    set: async (key, value, ttlMs) => { entries.set(key, { value, endsAt: now() + ttlMs }); },
    touch: async (key, ttlMs) => { const entry = live(key); if (entry) entry.endsAt = now() + ttlMs; },
    take: async (key) => { const value = live(key)?.value ?? null; entries.delete(key); return value; },
    remove: async (key) => { entries.delete(key); },
  };
}
export const APP_ORIGIN = "https://app.duebird.test";

// Tests about something else share one IP and would run into the limits.
const unlimited = { hit: async () => ({ count: 1, resetMs: 1 }) };

export async function startWorld({
  wrapDatabase = (database) => database, rateLimitStore = unlimited, trustedProxies, decide, taxRate,
  publicHttp = createPublicClient(), wrapVerifyToken = (verify) => verify, now, sessionStore = memorySessions(now),
} = {}) {
  const [db, keycloak] = await Promise.all([startDatabase(), startKeycloak()]);
  const http = createSafeClient({ allowedOrigins: [keycloak.config.url], internal: true });
  const logs = [];
  const mail = []; // { kind, email, token, ... }
  const dns = new Map(); // name -> TXT value, or an Error to throw
  const jobs = []; // { name, args }
  const stored = new Map(); // key -> { body, type }: the file store's content
  const state = { mailFails: false, jobsFail: false };
  // The mock provider itself, delivering its events to this API.
  const secrets = Object.fromEntries(["checkoutKey", "secretKey", "webhookSecret", "webhookSigningKey"].map((name) => [name, randomBytes(24).toString("hex")]));
  const signingKey = generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey;
  const apiTokens = createApiTokens({ issuer: API_ISSUER, audience: keycloak.config.audience, signingKey });
  let base;
  const providerOrigin = () => `http://127.0.0.1:${mock.server.address().port}`;
  const mock = createMockProvider({
    ...secrets, publicUrl: providerOrigin, retryDelaysMs: [0],
    webhookUrl: () => `${base}/v1/webhooks/payments`,
  });
  await new Promise((resolve) => { mock.server.listen(0, "127.0.0.1", resolve); });
  const providerHttp = createSafeClient({ allowedOrigins: [providerOrigin()], internal: true });
  const deliver = (kind) => async (message) => {
    if (state.mailFails) throw new Error("mail server down");
    mail.push({ kind, ...message });
  };
  const verifyToken = createTokenVerifier(keycloak.config, http, apiTokens);
  const app = createApp({
    sessionStore, now, appUrl: APP_ORIGIN, staffEmailDomain: keycloak.config.staff.emailDomain,
    signInWays: signInWays({ keycloak: keycloak.config, signIn: { memberSecret: "test", staffSecret: "test" }, appUrl: APP_ORIGIN, apiUrl: "https://api.duebird.test" },
      { verifyToken, verifyStaffToken: createStaffTokenVerifier(keycloak.config, http) }),
    database: wrapDatabase(db.database),
    paymentEvents: db.paymentEvents,
    webhookSecrets: [randomBytes(24).toString("hex"), secrets.webhookSecret], // two, as during a rotation
    provider: createProvider({
      url: providerOrigin(), checkoutKey: secrets.checkoutKey, checkoutOrigin: providerOrigin(), payUrl: "https://pay.duebird.test" }, providerHttp),
    files: {
      ...createFileStore({ url: "http://files", publicUrl: FILES, bucket: "duebird", accessKey: "duebird-api", secretKey: "files-secret" }, {
        async request(target, { method, body, headers }) {
          if (state.filesFail) throw new OutboundError("request_failed");
          const { pathname } = new URL(target);
          if (method === "DELETE") return { status: stored.delete(pathname) ? 204 : 404 };
          if (method !== "PUT") throw new Error("the API only adds and deletes files");
          stored.set(pathname, { body, type: headers["content-type"] });
          return { status: 200 };
        } }),
    },
    jobs: {
      async publish(name, args) {
        if (state.jobsFail) throw new Error("redis is down");
        jobs.push({ name, args });
      },
    },
    keycloak: createKeycloak(keycloak.config, http),
    verifyToken: wrapVerifyToken(verifyToken),
    apiTokens,
    mailer: { signup: deliver("signup"), invite: deliver("invite"), ownerNotice: deliver("ownerNotice"), moneyNotice: deliver("moneyNotice") },
    publicHttp,
    webhookSigningKey: secrets.webhookSigningKey,
    resolveTxt: async (name) => {
      const value = dns.get(name);
      if (value instanceof Error) throw value;
      if (value === undefined) throw Object.assign(new Error("no record"), { code: "ENOTFOUND" });
      return [["v=spf1 -all"], [value.slice(0, 10), value.slice(10)]]; // long records arrive in parts
    },
    ssoIssuer: keycloak.config.sso.issuer,
    rateLimitStore,
    trustedProxies,
    decide,
    taxRate,
    log: (event, fields) => logs.push({ event, ...fields }),
  });
  const server = await new Promise((resolve) => { const s = app.listen(0, "127.0.0.1", () => resolve(s)); });
  base = `http://127.0.0.1:${server.address().port}`;

  async function call(method, path, { body, token, headers = {} } = {}) {
    const res = await fetch(base + path, {
      method,
      headers: {
        ...(body !== undefined && { "content-type": "application/json" }),
        ...(token && { authorization: `Bearer ${token}` }),
        ...headers,
      },
      body: body === undefined || typeof body === "string" || Buffer.isBuffer(body) ? body : JSON.stringify(body),
      redirect: "manual",
    });
    const text = await res.text();
    return { status: res.status, headers: res.headers, text, json: text ? JSON.parse(text) : undefined };
  }

  // Mail goes out after the response, so wait for it.
  async function until(find, what) {
    for (let i = 0; i < 200; i += 1) {
      const found = find();
      if (found) return found;
      await sleep(10);
    }
    throw new Error(`never happened: ${what}`);
  }
  const mailTo = (email, kind) => until(() => mail.findLast((m) => m.email === email && m.kind === kind), `${kind} mail to ${email}`);
  const logged = (event, where = () => true) => until(() => logs.find((entry) => entry.event === event && where(entry)), event);

  // The access token someone would get from Keycloak. `mfaAge`: seconds since an
  // MFA check. `at`: when they signed in; one second ahead, because a session
  // that starts in the same second as another was ended counts as ended.
  function signIn(email, { at = seconds(1), mfaAge } = {}) {
    const account = keycloak.users.get(email);
    return keycloak.sign({ claims: {
      sub: account.subject, email, auth_time: mfaAge === undefined ? at : seconds(-mfaAge), acr: mfaAge === undefined ? "password" : "mfa",
    } });
  }
  const signInThrough = (orgId, email, { subject = `${orgId}:${email}`, at = seconds(1), ...claims } = {}) => keycloak.sign({
    realm: "duebird-sso", claims: { sub: subject, email, email_verified: false, identity_provider: `org-${orgId}`, auth_time: at, ...claims } });

  // A browser with its cookies. Everything it sends comes from the web app, unless told
  // otherwise.
  function browser() {
    const cookies = new Map();
    const go = async (method, path, { headers, ...options } = {}) => {
      const res = await call(method, path, { ...options, headers: { origin: APP_ORIGIN, ...(cookies.size && { cookie: [...cookies].map((pair) => pair.join("=")).join("; ") }), ...headers } });
      for (const line of res.headers.getSetCookie()) {
        const [, name, value] = /^([^=]+)=([^;]*)/.exec(line);
        if (value) cookies.set(name, value); else cookies.delete(name);
      }
      return res;
    };
    // All the way through Keycloak. `token` is what it answers with.
    const signIn = async (start, token) => {
      const { headers } = await go("GET", start);
      const back = new URL(keycloak.approve(headers.get("location"), await token));
      return go("GET", back.pathname + back.search);
    };
    return { cookies, go, signIn };
  }
  const staffToken = ({ email = "sara@duebird.test", name = "Sara Staff", sub = STAFF_ID, ...claims } = {}, options = {}) => keycloak.sign({
    realm: "duebird-staff", ...options, claims: { sub, aud: "duebird-admin", email, name, acr: "passkey", auth_time: seconds(), ...claims } });
  async function staffBrowser(claims) {
    const staff = browser();
    const res = await staff.signIn("/internal/staff/sign-in", staffToken(claims));
    if (!staff.cookies.has("__Host-duebird_staff")) throw new Error(`staff: ${res.status} ${res.headers.get("location")}`);
    return staff;
  }

  async function signUp({ email, organizationName }) {
    const before = mail.length;
    const res = await call("POST", "/v1/signup", { body: { email, organizationName } });
    if (res.status !== 202) return res;
    const { token } = await until(() => mail.slice(before).find((m) => m.kind === "signup" && m.email === email.toLowerCase()), "signup mail");
    return call("POST", "/v1/signup/verify", { body: { token } });
  }

  async function invite(orgId, ownerEmail, email, role) {
    const before = mail.length;
    const res = await call("POST", `/v1/orgs/${orgId}/invites`, { token: await signIn(ownerEmail, { mfaAge: 5 }), body: { email, role } });
    if (res.status !== 201) return { res };
    const message = await until(() => mail.slice(before).find((m) => m.kind === "invite" && m.email === email.toLowerCase()), "invite mail");
    return { res, token: message.token };
  }
  async function join(orgId, ownerEmail, email, role) {
    const { token } = await invite(orgId, ownerEmail, email, role);
    const res = await call("POST", "/v1/invites/accept", { token: await signIn(email), body: { token } });
    if (res.status !== 200) throw new Error(`accept: ${res.status} ${res.text}`);
    return res.json; // the Member
  }

  // An API key, and a token for it, the way an integration gets them.
  async function addKey(org, scopes, { as = org.owner, ...fields } = {}) {
    const res = await call("POST", `/v1/orgs/${org.id}/api-keys`, { token: await signIn(as, { mfaAge: 5 }), body: { name: "Integration", scopes, ...fields } });
    if (res.status !== 201) throw new Error(`key: ${res.status} ${res.text}`);
    return res.json;
  }
  const basic = ({ id, key }) => `Basic ${Buffer.from(`${id}:${key}`).toString("base64")}`;
  const exchange = (key, form, headers = {}) => call("POST", "/v1/oauth/token", {
    body: new URLSearchParams(form).toString(), headers: { "content-type": "application/x-www-form-urlencoded", authorization: basic(key), ...headers } });
  async function tokenFor(key, scopes = key.scopes) {
    const { json } = await exchange(key, { grant_type: "client_credentials", scope: scopes.join(" ") });
    return json.access_token;
  }

  return {
    addKey, exchange, tokenFor, apiTokens, signingKey,
    browser, staffToken, staffBrowser, sessionStore,
    app, db, keycloak, logs, mail, dns, state, jobs, stored, mock, secrets, call, until, mailTo, logged, signIn, signInThrough, signUp, invite, join,

    // Everyone in the test plan. Resolves to { a, b }: { id, owner, accountant,
    // viewer, members: { role: Member } }.
    async populate() {
      const organizations = {};
      for (const [key, owner] of [["a", nile], ["b", delta]]) {
        const { json: { id } } = await signUp(owner);
        const domain = owner.email.split("@")[1];
        const org = { id, owner: owner.email, accountant: `accountant@${domain}`, viewer: `viewer@${domain}`, members: {} };
        for (const role of ["accountant", "viewer"]) org.members[role] = await join(id, org.owner, org[role], role);
        org.members.mona = await join(id, org.owner, "mona@books.test", "accountant");
        organizations[key] = org;
      }
      return organizations;
    },

    // A customer and a draft invoice, made by the organization's owner.
    async addCustomer(org, fields = {}) {
      const res = await call("POST", `/v1/orgs/${org.id}/customers`, { token: await signIn(org.owner), body: { name: "Cairo Books", ...fields } });
      if (res.status !== 201) throw new Error(`customer: ${res.status} ${res.text}`);
      return res.json;
    },
    async addInvoice(org, { customerId, ...fields } = {}) {
      const body = { ...invoiceFields(customerId ?? (await this.addCustomer(org)).id), ...fields };
      const res = await call("POST", `/v1/orgs/${org.id}/invoices`, { token: await signIn(org.owner), body });
      if (res.status !== 201) throw new Error(`invoice: ${res.status} ${res.text}`);
      return res.json;
    },
    // What the worker does: issues the invoice and makes its links. Resolves to
    // the tokens that the email would hold.
    async deliver(invoiceId) {
      const [payToken, reportToken] = [newToken(), newToken()];
      await db.inspect(
        `WITH issued AS (UPDATE invoices SET status = 'sent', issued_at = coalesce(issued_at, now()) WHERE public_id = $1 RETURNING *),
              send AS (INSERT INTO invoice_sends (organization_id, invoice_id, requested_by, recipient, status)
                       SELECT organization_id, id, created_by, 'payer@x.test', 'sent' FROM issued RETURNING *)
         INSERT INTO pay_links (organization_id, invoice_id, send_id, token_hash, report_token_hash)
         SELECT organization_id, invoice_id, id, $2, $3 FROM send`, [invoiceId, hashToken(payToken), hashToken(reportToken)]);
      return { payToken, reportToken };
    },
    // What the worker does with a PDF: finishes the request.
    finishPdf: (invoiceId, status = "ready") => db.inspect(
      "UPDATE invoice_pdfs SET status = $2 WHERE status = 'queued' AND invoice_id = (SELECT id FROM invoices WHERE public_id = $1) RETURNING public_id", [invoiceId, status]),
    // An event as the provider would sign it. `sent` changes what is sent after that.
    event(body, { seconds, secret = secrets.webhookSecret, sent = {} } = {}) {
      const bytes = Buffer.from(typeof body === "string" ? body : JSON.stringify(body));
      return call("POST", "/v1/webhooks/payments", {
        body: (sent.body ?? bytes).toString(), headers: { "provider-signature": sent.signature ?? sign(bytes, secret, seconds) } });
    },

    // An invoice in some state, and a payment, without going through any of that.
    issue: (invoiceId, status = "sent") =>
      db.inspect("UPDATE invoices SET status = $2, issued_at = now() WHERE public_id = $1", [invoiceId, status]),
    pay: (invoiceId, status = "succeeded", amount = 1) => db.inspect(
      `INSERT INTO payments (organization_id, invoice_id, amount, currency, status, provider_payment_id)
       SELECT organization_id, id, $2, currency, $3, 'pay_' || gen_random_uuid() FROM invoices WHERE public_id = $1 RETURNING public_id`, [invoiceId, amount, status]),

    // Sets up single sign-on for an organization, with one verified domain.
    async enableSso(orgId, ownerEmail, domain, { enforced = false } = {}) {
      const token = await signIn(ownerEmail, { mfaAge: 5 });
      const saved = await call("PUT", `/v1/orgs/${orgId}/sso`, { token, body: samlSettings({ enforced }) });
      if (saved.status !== 200) throw new Error(`sso: ${saved.status} ${saved.text}`);
      const { json: added } = await call("POST", `/v1/orgs/${orgId}/sso/domains`, { token, body: { domain } });
      dns.set(`_duebird.${domain}`, /"(.+)"/.exec(added.txtRecord)[1]);
      const { json } = await call("POST", `/v1/orgs/${orgId}/sso/domains/${added.id}/verify`, { token });
      if (json.status !== "verified") throw new Error(`domain: ${JSON.stringify(json)}`);
      return json;
    },

    async close() {
      await new Promise((resolve) => { server.close(resolve); server.closeAllConnections(); });
      await new Promise((resolve) => { mock.server.close(resolve); mock.server.closeAllConnections(); });
      await Promise.all([http.close(), providerHttp.close()]);
      await Promise.all([keycloak.close(), db.close()]);
    },
  };
}

export const invoiceFields = (customerId) => ({
  customerId, dueDate: "2027-01-31", lineItems: [{ description: "Logo design", quantity: 2, unitAmount: 1250 }] });

// A file as a browser's form sends it. `parts`: [field, name or null, content] each.
export function form(parts, boundary = "test-boundary") {
  const body = Buffer.concat([...parts.flatMap(([field, name, content, type = "application/octet-stream"]) => [
    Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${field}"${name === null ? "" : `; filename="${name}"\r\nContent-Type: ${type}`}\r\n\r\n`),
    Buffer.from(content), Buffer.from("\r\n")]), Buffer.from(`--${boundary}--\r\n`)]);
  return { body, headers: { "content-type": `multipart/form-data; boundary=${boundary}` } };
}

export const samlSettings = (extra = {}) => ({
  protocol: "saml", issuer: `https://idp.example/${randomUUID()}`, signOnUrl: "https://idp.example/sso", certificate: CERTIFICATE, ...extra });

// Public certificate of an invented provider. Its key was never kept.
const CERTIFICATE = `-----BEGIN CERTIFICATE-----
MIIDDzCCAfegAwIBAgIUW22bJYCD557bNHIh/3XdKNtJRLIwDQYJKoZIhvcNAQEL
BQAwFjEUMBIGA1UEAwwLaWRwLmV4YW1wbGUwIBcNMjYxMjI2MTkwMDQwWhgPMjEy
NjEyMDIxOTAwNDBaMBYxFDASBgNVBAMMC2lkcC5leGFtcGxlMIIBIjANBgkqhkiG
9w0BAQEFAAOCAQ8AMIIBCgKCAQEAtSBWfHDYjBQC7uMIIJ+cL7m1hGKOLOIAUT+B
f3EcEQGXbscRyQGYAw4aDvSGLdCR+QYxN0+UYtgPa3KD6XkIV4RO/fnNad7Et5bs
QpV8XTJ2Y/++zxorga3NWZCsUFpaC8MIkCMewNs9Swu1ryemKSs5Aw1pNxadUegP
ogaUE1ZZrFF/Oi27fyyswjCpd+m8bzEmQUrXFvHRdrJIIPwEc41JyjdISXWD/tqy
Qup1TqE+xG7wMwewGqBcFFs2Hlt/Jo9fq0y87qXJOg11o1XvfYTOaWzzTPhAgcRe
TGD4O1DNx8Bnts7JEYF/d+/HMyKcgwQC0stdVZYqm0Auc3KopQIDAQABo1MwUTAd
BgNVHQ4EFgQUMChWH4RDrfQazoJ2K2ET0/993bQwHwYDVR0jBBgwFoAUMChWH4RD
rfQazoJ2K2ET0/993bQwDwYDVR0TAQH/BAUwAwEB/zANBgkqhkiG9w0BAQsFAAOC
AQEAM+UWb0ml1X2zG4bjafR42Nn6P93uKni829A675u6SUK8O5yECY7mzzccjIll
Ra6wCXeJqNJnluXbn02GIuCjW1ZtWh58Hafq2+jHP+eJXlGlNk57N2n2xDSLaflC
GN534xBzezgjqB8nNJimnWw0Vi3nU7q4vOP+RmwrQ/6mh4MJkBIDjiuTJkQnzkxX
QqIuWnLbMJN9G81ZAFKWejFlQVXbVE04aRzYQ0KFFlx33qi9p1LoZTCzejUaLkJg
CHw8Phy9cx9nAlqKxabIEBpITexrc+HddbXVolTUkUhaoA3aNJFfwsMys11HR1U7
QoK1qjNiU9+z2AyZmOQt3NPbfQ==
-----END CERTIFICATE-----`;
