// The API wired as in src/index.js, on a test database and a stand-in Keycloak,
// with the people of the test plan: organizations Nile Design (A) and Delta
// Foods (B), each with an owner, an accountant and a viewer, and Mona, an
// accountant in both. Everyone gets in the way real people do.
import { randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { createApp } from "../../src/app.js";
import { createKeycloak } from "../../src/auth/keycloak.js";
import { createTokenVerifier } from "../../src/auth/tokens.js";
import { createPublicClient, createSafeClient } from "../../src/http/safe-client.js";
import { startDatabase } from "./database.js";
import { seconds, startKeycloak } from "./keycloak.js";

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

// Tests about something else share one IP and would run into the limits.
const unlimited = { hit: async () => ({ count: 1, resetMs: 1 }) };

export async function startWorld({
  wrapDatabase = (database) => database, rateLimitStore = unlimited, trustedProxies, decide, taxRate,
  publicHttp = createPublicClient(),
} = {}) {
  const [db, keycloak] = await Promise.all([startDatabase(), startKeycloak()]);
  const http = createSafeClient({ allowedOrigins: [keycloak.config.url], internal: true });
  const logs = [];
  const mail = []; // { kind, email, token, ... }
  const dns = new Map(); // name -> TXT value, or an Error to throw
  const state = { mailFails: false };
  const deliver = (kind) => async (message) => {
    if (state.mailFails) throw new Error("mail server down");
    mail.push({ kind, ...message });
  };
  const app = createApp({
    database: wrapDatabase(db.database),
    keycloak: createKeycloak(keycloak.config, http),
    verifyToken: createTokenVerifier(keycloak.config, http),
    mailer: { signup: deliver("signup"), invite: deliver("invite"), ownerNotice: deliver("ownerNotice") },
    publicHttp,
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
  const base = `http://127.0.0.1:${server.address().port}`;

  async function call(method, path, { body, token, headers = {} } = {}) {
    const res = await fetch(base + path, {
      method,
      headers: {
        ...(body !== undefined && { "content-type": "application/json" }),
        ...(token && { authorization: `Bearer ${token}` }),
        ...headers,
      },
      body: body === undefined || typeof body === "string" ? body : JSON.stringify(body),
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

  return {
    app, db, keycloak, logs, mail, dns, state, call, until, mailTo, logged, signIn, signInThrough, signUp, invite, join,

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
    // What sprint 3 will do: sending an invoice, and a payment arriving for it.
    issue: (invoiceId, status = "sent") =>
      db.inspect("UPDATE invoices SET status = $2, issued_at = now() WHERE public_id = $1", [invoiceId, status]),
    pay: (invoiceId, status = "succeeded", amount = 1) => db.inspect(
      `INSERT INTO payments (organization_id, invoice_id, amount, currency, status)
       SELECT organization_id, id, $2, currency, $3 FROM invoices WHERE public_id = $1`, [invoiceId, amount, status]),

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
      await http.close();
      await Promise.all([keycloak.close(), db.close()]);
    },
  };
}

export const invoiceFields = (customerId) => ({
  customerId, dueDate: "2027-01-31", lineItems: [{ description: "Logo design", quantity: 2, unitAmount: 1250 }] });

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
