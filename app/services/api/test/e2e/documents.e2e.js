// Sprint 4 with every service real but the vendors: a logo, tax, the renderer, the
// file store and its gateway. TC-PDF-1.1 to 1.3, TC-ATT-1.3, DT-04. app/compose.yaml only.
import { before, test } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { promisify } from "node:util";
import { withPassword } from "../support/browser.js";
import { address, API, call, createUser, FILES, inService, mailed, password, sql, unique } from "../support/environment.js";
import { PNG } from "../support/images.js";

const HOSTILE = '<script>alert(1)</script><img src="http://files:9000/duebird/x">';
const owner = { email: `docs-${unique}@example.test`, password: password() };
let org, token;

const api = async (method, path, body) => {
  const res = await call(method, path, { token, body });
  assert.ok(res.status < 300, `${method} ${path}: ${res.status} ${res.text}`);
  return res.json;
};
const get = (path, headers = { authorization: `Bearer ${token}` }) => fetch(API + path, { redirect: "manual", headers });
// Reads the answer to its end, or the open connection keeps the test process alive.
const statusOf = async (...request) => {
  const res = await fetch(...request);
  await res.arrayBuffer();
  return res.status;
};
async function link(path, headers) {
  for (let i = 0; i < 100; i += 1) {
    const res = await get(path, headers);
    await res.arrayBuffer();
    if (res.status === 302) return res.headers.get("location");
    assert.equal(res.status, 202);
    await sleep(200);
  }
  return assert.fail("the PDF never came");
}
async function draft(fields = {}) {
  const email = `payer-${randomUUID().slice(0, 8)}@example.test`;
  const customer = await api("POST", `/v1/orgs/${org}/customers`, { name: HOSTILE, email });
  const { id } = await api("POST", `/v1/orgs/${org}/invoices`, {
    customerId: customer.id, dueDate: "2027-01-31", lineItems: [{ description: "Work", quantity: 1, unitAmount: 5000 }], ...fields });
  return { id, email };
}
async function sent(fields) {
  const invoice = await draft(fields);
  await api("POST", `/v1/orgs/${org}/invoices/${invoice.id}/send`);
  invoice.payToken = await mailed(invoice.email, /\/pay#token=([\w-]{43})/);
  for (let i = 0; i < 50 && (await api("GET", `/v1/orgs/${org}/invoices/${invoice.id}`)).status !== "sent"; i += 1) await sleep(100);
  return invoice;
}

before(async () => {
  const subject = await createUser("duebird", { ...owner, firstName: "S", lastName: "S" });
  org = sql(`WITH o AS (INSERT INTO organizations (name) VALUES ('Docs ${unique}') RETURNING id, public_id),
    u AS (INSERT INTO users (keycloak_subject, email, display_name) VALUES ('${subject}', '${owner.email}', 'S') RETURNING id),
    m AS (INSERT INTO memberships (organization_id, user_id, role) SELECT o.id, u.id, 'owner' FROM o, u) SELECT public_id FROM o`).split("\n")[0];
  ({ token } = await withPassword(owner));
});

test("logo, tax and PDF, from upload to download", async () => {
  const uploaded = await fetch(`${API}/v1/orgs/${org}/logo`, { method: "PUT", body: PNG, headers: { authorization: `Bearer ${token}`, "content-type": "image/png" } });
  assert.equal(uploaded.status, 204);
  const { logoUrl } = await api("GET", `/v1/orgs/${org}`);
  assert.deepEqual(Buffer.from(await (await fetch(logoUrl)).arrayBuffer()), PNG);

  const invoice = await sent({ notes: HOSTILE });
  const stored = await api("GET", `/v1/orgs/${org}/invoices/${invoice.id}`);
  assert.deepEqual([stored.subtotal, stored.tax, stored.total, stored.taxRate, stored.taxJurisdiction], [5000, 700, 5700, "14", "Egypt"]);

  const mine = await link(`/v1/orgs/${org}/invoices/${invoice.id}/pdf`);
  assert.ok(mine.startsWith(`${FILES}/duebird/pdfs/${org}/`));
  const file = await fetch(mine);
  const bytes = Buffer.from(await file.arrayBuffer());
  assert.equal(bytes.subarray(0, 5).toString(), "%PDF-");
  assert.deepEqual([file.headers.get("content-type"), file.headers.get("content-disposition"), file.headers.get("x-content-type-options")],
    ["application/pdf", `attachment; filename="${stored.number}.pdf"`, "nosniff"]);
  assert.match(file.headers.get("content-security-policy"), /sandbox/);
  // The payer gets the same file, and nothing about it says who else may.
  const theirs = await link(`/v1/pay/${invoice.payToken}/pdf`, { "x-forwarded-for": address() });
  assert.equal(new URL(theirs).pathname, new URL(mine).pathname);
});

test("the gateway lets through signed downloads and nothing else", async () => {
  const invoice = await sent();
  const url = await link(`/v1/orgs/${org}/invoices/${invoice.id}/pdf`);
  assert.equal(await statusOf(url), 200); // control
  const other = url.replace(/[0-9a-f]{12}(?=\?)/, "000000000000");
  for (const [name, target, options] of [
    ["another file", other], ["shown instead of saved", url.replace("attachment", "inline")], ["as HTML", url.replace("application%2Fpdf", "text%2Fhtml")],
    ["longer", url.replace("X-Amz-Expires=300", "X-Amz-Expires=9999")], ["unsigned", url.split("?")[0]], ["written to", url, { method: "PUT", body: "x" }], ["deleted", url, { method: "DELETE" }],
    ["the bucket", `${FILES}/duebird?X-Amz-Signature=x`], ["management", `${FILES}/rustfs/admin/v3/info?X-Amz-Signature=x`], ["health", `${FILES}/health`],
    ["a path trick", `${FILES}/duebird/pdfs/../../rustfs/admin/v3/info?X-Amz-Signature=x`], ["an encoded one", `${FILES}/duebird/pdfs/%2e%2e%2f%2e%2e%2frustfs/admin?X-Amz-Signature=x`],
  ]) assert.ok([403, 404].includes(await statusOf(target, options)), name);
});

test("the renderer can reach none of the services, not even by address", () => {
  const probe = "import socket,sys\ntry:\n socket.create_connection((sys.argv[1], int(sys.argv[2])), 2); print('CONNECTED')\nexcept OSError: print('refused')";
  const addressOf = (service) => inService(service, "hostname", "-i").split(" ")[0];
  const targets = [["postgres", 5432], ["redis-jobs", 6379], ["files", 9000], ["api", 8080]];
  for (const [service, port] of [...targets.map(([name, port]) => [addressOf(name), port]), ...targets, ["1.1.1.1", 443], ["169.254.169.254", 80]]) {
    assert.equal(inService("renderer", "python", "-c", probe, service, String(port)), "refused", `${service}:${port}`);
  }
  assert.equal(inService("scheduler", "python", "-c", probe, addressOf("postgres"), "5432"), "CONNECTED"); // control
});

test("with a bad tax provider the invoice stays a draft, and HTML from it is only text", async () => {
  const compose = (mode) => promisify(execFile)("docker", ["compose", "up", "-d", "--no-deps", "--wait", "tax-provider"], {
    cwd: new URL("../../../../", import.meta.url), env: { ...process.env, TAX_MODE: mode } });
  try {
    await compose("wrong_type");
    const held = await draft();
    await api("POST", `/v1/orgs/${org}/invoices/${held.id}/send`);
    const attempts = () => sql(`SELECT s.attempts || s.status FROM invoice_sends s JOIN invoices i ON i.id = s.invoice_id WHERE i.public_id = '${held.id}'`);
    for (let i = 0; i < 100 && attempts() !== "1queued"; i += 1) await sleep(100);
    assert.equal(attempts(), "1queued");
    const { status, tax, taxRate } = await api("GET", `/v1/orgs/${org}/invoices/${held.id}`);
    assert.deepEqual([status, tax, taxRate], ["draft", 0, undefined]);

    await compose("html");
    const invoice = await sent();
    assert.match((await api("GET", `/v1/orgs/${org}/invoices/${invoice.id}`)).taxJurisdiction, /^"><script>/);
    assert.equal(await statusOf(await link(`/v1/orgs/${org}/invoices/${invoice.id}/pdf`)), 200);
  } finally {
    await compose("honest");
  }
});
