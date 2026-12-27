// Sprint 7 with every service real: a report and an export from request to download, and an
// integration that has nothing but an API key. TC-RPT-1.2, TC-API-1.1, 2.1 and 3.1,
// TC-RFD-1.4. app/compose.yaml only.
import { before, test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { address, API, call, createUser, FILES, inService, mailed, password, sql, unique } from "../support/environment.js";
import { withPassword } from "../support/browser.js";

const owner = { email: `api-${unique}@example.test`, password: password() };
let org, other, token, key;

async function until(read, what) {
  for (let i = 0; i < 300; i += 1) {
    const found = await read();
    if (found) return found;
    await sleep(200);
  }
  return assert.fail(`never happened: ${what}`);
}
const api = async (method, path, body, as = token) => {
  const res = await call(method, `/v1/orgs/${org}${path}`, { token: as, body });
  assert.ok(res.status < 300, `${method} ${path}: ${res.status} ${res.text}`);
  return res.json;
};
const exchange = ({ id, key: secret }, scope) => fetch(`${API}/v1/oauth/token`, {
  method: "POST", headers: { authorization: `Basic ${btoa(`${id}:${secret}`)}`, "x-forwarded-for": address() }, body: new URLSearchParams({ grant_type: "client_credentials", scope }) });
const tokenFor = async (scope) => (await (await exchange(key, scope)).json()).access_token;
async function download(link) {
  const res = await fetch(link);
  return { status: res.status, headers: res.headers, text: await res.text() };
}

before(async () => {
  const subject = await createUser("duebird", { ...owner, firstName: "A", lastName: "P" });
  [org, other] = ["Nile", "Delta"].map((name) => sql(`WITH o AS (INSERT INTO organizations (name) VALUES ('${name} ${unique}') RETURNING id, public_id) SELECT public_id FROM o`).split("\n")[0]);
  sql(`WITH u AS (INSERT INTO users (keycloak_subject, email, display_name) VALUES ('${subject}', '${owner.email}', 'A') RETURNING id)
       INSERT INTO memberships (organization_id, user_id, role) SELECT o.id, u.id, 'owner' FROM organizations o, u WHERE o.public_id = '${org}'`);
  sql(`INSERT INTO customers (organization_id, name) SELECT id, 'Of Delta' FROM organizations WHERE public_id = '${other}'`);
  ({ token } = await withPassword(owner));
  const customer = await api("POST", "/customers", { name: "=1+1 شركة النيل" });
  await api("POST", "/invoices", { customerId: customer.id, dueDate: "2027-01-31", lineItems: [{ description: "Work", quantity: 1, unitAmount: 5000 }] });
  // Creating a key takes an MFA check, which the browser test has. Here a row stands in for it.
  key = { id: randomUUID(), key: `dbk_live_${randomUUID().replaceAll("-", "").repeat(2)}` };
  sql(`INSERT INTO api_keys (public_id, organization_id, name, prefix, key_hash, scopes, created_by)
       SELECT '${key.id}', m.organization_id, 'E2E', 'dbk_live_xxxx', sha256('${key.key}'), '{customers:read,exports:create,refunds:write}', m.user_id
         FROM memberships m JOIN organizations o ON o.id = m.organization_id WHERE o.public_id = '${org}'`);
});

test("a saved report is ready soon after, as a safe CSV behind a link for this file only", async () => {
  const { id } = await api("POST", "/reports", { name: "All", columns: ["invoice_number", "customer_name", "total"], filters: { status: ["draft"] } });
  const open = () => fetch(`${API}/v1/orgs/${org}/reports/${id}/latest`, { redirect: "manual", headers: { authorization: `Bearer ${token}` } });
  const link = await until(async () => (await open()).headers.get("location"), "the report");
  assert.ok(link.startsWith(`${FILES}/duebird/reports/${org}/`));
  const file = await download(link);
  assert.equal(file.text, '"invoice_number","customer_name","total"\r\n"INV-000001","\'=1+1 شركة النيل","50.00"\r\n');
  assert.equal(file.headers.get("x-content-type-options"), "nosniff");
  assert.match(file.headers.get("content-disposition"), /^attachment; filename="report\.csv"$/);
  for (const changed of [link.replace(org, other), link.replace("attachment", "inline"), link.split("?")[0], link.replace("/reports/", "/exports/")]) {
    assert.ok([403, 404].includes((await download(changed)).status));
  }
});

test("an integration exports its own organization with nothing but its key", async () => {
  const exporting = await tokenFor("exports:create");
  const { id } = await api("POST", "/exports", { dataset: "customers" }, exporting);
  const { downloadUrl } = await until(async () => {
    const job = await api("GET", `/exports/${id}`, undefined, exporting);
    return job.status === "done" && job;
  }, "the export");
  assert.equal(new URL(downloadUrl).searchParams.get("X-Amz-Expires"), "900");
  const { status, text } = await download(downloadUrl);
  assert.equal(status, 200);
  assert.ok(text.includes("شركة النيل") && !text.includes("Of Delta"));
  for (const path of [`/v1/orgs/${other}/exports/${id}`, `/v1/orgs/${org}/customers`]) assert.equal((await call("GET", path, { token: exporting })).status, 404, path);
  assert.equal((await call("GET", "/v1/me", { token: exporting })).status, 401);
});

test("a key can't get more than it has, and its tokens end with it", async () => {
  assert.equal((await exchange(key, "customers:read invoices:write")).status, 400);
  assert.equal((await exchange({ ...key, key: key.key.replace(/.$/, "z") }, "customers:read")).status, 401);
  const reading = await tokenFor("customers:read");
  assert.equal((await call("GET", `/v1/orgs/${org}/customers`, { token: reading })).status, 200);
  sql(`UPDATE api_keys SET expires_at = now() WHERE public_id = '${key.id}'`);
  assert.equal((await call("GET", `/v1/orgs/${org}/customers`, { token: reading })).status, 401);
  assert.equal((await exchange(key, "customers:read")).status, 401);
  sql(`UPDATE api_keys SET expires_at = NULL WHERE public_id = '${key.id}'`);
});

test("six refunds at the same moment with a token are five, over real connections (SC-RFD-1.4)", async () => {
  const payment = sql(`INSERT INTO payments (organization_id, invoice_id, amount, currency, status, provider_payment_id)
    SELECT i.organization_id, i.id, 5000, 'USD', 'succeeded', 'pay_${unique}' FROM invoices i JOIN organizations o ON o.id = i.organization_id WHERE o.public_id = '${org}' LIMIT 1 RETURNING public_id`).split("\n")[0];
  const refunding = await tokenFor("refunds:write");
  const answers = await Promise.all(Array.from({ length: 6 }, () => fetch(`${API}/v1/orgs/${org}/payments/${payment}/refunds`, {
    method: "POST", headers: { authorization: `Bearer ${refunding}`, "content-type": "application/json", "idempotency-key": randomUUID() }, body: JSON.stringify({ amount: 100, reason: "Damaged" }) })));
  assert.deepEqual(answers.map(({ status }) => status).sort(), [201, 201, 201, 201, 201, 429]);
  await mailed(owner.email, /A refund of USD 1\.00 was requested with an API key/);
  assert.equal((await api("GET", "/payments"))[0].id, payment);
});

test("in the file store, the API can read reports and exports but not write or delete them", () => {
  const attempt = (method, kind) => inService("api", "node", "-e", `
    import("/app/src/files/signature.js").then(async ({ signedHeaders }) => {
      const target = process.env.FILES_URL + "/duebird/${kind}/${org}/${randomUUID()}";
      const headers = signedHeaders({ method: "${method}", target, accessKey: "duebird-api", secretKey: process.env.FILES_PASSWORD });
      console.log((await fetch(target, { method: "${method}", headers })).status);
    })`);
  for (const kind of ["reports", "exports"]) assert.deepEqual([attempt("PUT", kind), attempt("DELETE", kind)], ["403", "403"], kind);
});
