// The product from the outside, once through: what one new customer does in their first
// hour. Everything here goes through the API, Keycloak's pages, the emails and the payer's
// links, with a browser's session cookie. Nothing is put into the database by hand, so when
// this passes the stack stands. `npm run test:smoke` runs it alone. app/compose.yaml only.
import { before, test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { address, API, APP, call, FILES, inbox, mailed, password, PROVIDER, unique } from "../support/environment.js";
import { authenticatorApp, createBrowser } from "../support/browser.js";
import { pdf } from "../support/images.js";
import { form } from "../support/world.js";

const owner = { email: `first-hour-${unique}@example.test`, password: password() };
const payer = `payer-${unique}@example.test`;
const DUE = 5700; // 50.00 and the mock tax provider's 14%
const [ONE_DAY, DUE_IN_DAYS] = [24 * 60 * 60 * 1000, 30];
const dueDate = new Date(Date.now() + DUE_IN_DAYS * ONE_DAY).toISOString().slice(0, 10);
let browser, org, customer, invoice, payment, payToken;

// The web app's own requests: the session cookie and the app's Origin.
async function web(method, path, { json, body, headers } = {}) {
  const res = await fetch(`${API}/v1/orgs/${org}${path}`, {
    method, redirect: "manual", body: json ? JSON.stringify(json) : body,
    headers: { cookie: `__Host-duebird_session=${browser.cookie("__Host-duebird_session")}`, origin: APP, "x-forwarded-for": address(),
      "idempotency-key": randomUUID(), ...(json && { "content-type": "application/json" }), ...headers } });
  const text = await res.text();
  assert.ok(res.status < 400, `${method} ${path}: ${res.status} ${text}`);
  return { status: res.status, location: res.headers.get("location"), json: text ? JSON.parse(text) : undefined };
}
const get = async (path) => (await web("GET", path)).json;
async function until(read, what, seconds = 60) {
  for (let i = 0; i < seconds * 5; i += 1) {
    const found = await read();
    if (found) return found;
    await sleep(200);
  }
  return assert.fail(`never happened: ${what}`);
}
async function download(link) {
  assert.ok(link.startsWith(FILES), link);
  const res = await fetch(link);
  assert.equal(res.status, 200, link);
  return Buffer.from(await res.arrayBuffer());
}

before(async () => {
  assert.equal((await fetch(APP)).status, 200, "the web app answers");
});

test("sign up, choose a password, and the organization is there", async () => {
  assert.equal((await call("POST", "/v1/signup", { ip: address(), body: { email: owner.email, organizationName: `First hour ${unique}` } })).status, 202);
  const verified = await call("POST", "/v1/signup/verify", { ip: address(), body: { token: await mailed(owner.email, /#token=([\w-]{43})/) } });
  assert.equal(verified.status, 201, verified.text);
  org = verified.json.id;
  const visitor = createBrowser();
  let page = await visitor.open(await mailed(owner.email, /https?:\/\/\S+action-token\S+/));
  const proceed = /<a[^>]*href="([^"]*action-token[^"]*)"/.exec(page.page);
  if (proceed) page = await visitor.open(new URL(proceed[1].replaceAll("&amp;", "&"), page.url).href);
  await visitor.submit(page, { "password-new": owner.password, "password-confirm": owner.password });
});

test("sign in with a browser, with a one-time code (refunds ask for one)", async () => {
  const setup = createBrowser();
  const page = await setup.submit(await setup.start({ acr: "mfa" }), { username: owner.email, password: owner.password });
  const app = authenticatorApp(/name="totpSecret" value="([^"]+)"/.exec(page.page)[1]);
  await setup.submit(page, { totp: await app(), userLabel: "smoke" });

  browser = createBrowser();
  const asked = await browser.submit(await browser.open(`${API}/v1/auth/sign-in`), { username: owner.email, password: owner.password });
  const back = await browser.submit(asked, { otp: await app() });
  assert.equal(back.url, `${APP}/`);
  const me = (await browser.call("GET", "/v1/me")).json;
  assert.deepEqual([me.email, me.memberships.map(({ orgId, role }) => [orgId, role])], [owner.email, [[org, "owner"]]]);
});

test("add a customer, and create an invoice and send it", async () => {
  customer = (await web("POST", "/customers", { json: { name: "Nile Design", email: payer } })).json;
  invoice = (await web("POST", "/invoices", { json: { customerId: customer.id, dueDate, lineItems: [{ description: "Work", quantity: 1, unitAmount: 5000 }] } })).json;
  assert.equal(invoice.status, "draft");
  assert.equal((await web("POST", `/invoices/${invoice.id}/send`)).status, 202);
  payToken = await mailed(payer, /\/pay#token=([\w-]{43})/);
  await until(async () => (await get(`/invoices/${invoice.id}`)).status === "sent", "the invoice is sent");
  assert.equal((await inbox(payer)).length, 1);
});

test("pay it on the provider's page, and the webhook marks it paid", async () => {
  const { json: seen } = await call("GET", `/v1/pay/${payToken}`, { ip: address() });
  assert.deepEqual([seen.amountDue, seen.status], [DUE, "sent"]);
  const { json: { redirectUrl } } = await call("POST", `/v1/pay/${payToken}/checkout`, { ip: address() });
  assert.ok(redirectUrl.startsWith(PROVIDER));
  assert.equal((await fetch(`${redirectUrl}/pay`, { method: "POST", redirect: "manual" })).status, 303);
  await until(async () => (await get(`/invoices/${invoice.id}`)).status === "paid", "the invoice is paid");
  payment = (await get("/payments")).find(({ invoiceId }) => invoiceId === invoice.id);
  assert.deepEqual([payment.amount, payment.status], [DUE, "succeeded"]);
});

test("make the PDF and download it", async () => {
  const link = await until(async () => (await web("GET", `/invoices/${invoice.id}/pdf`)).location, "the PDF");
  assert.equal((await download(link)).subarray(0, 5).toString(), "%PDF-");
});

test("refund part of it, and credit the rest", async () => {
  assert.equal((await web("POST", `/payments/${payment.id}/refunds`, { json: { amount: 2000, reason: "Damaged goods" } })).status, 201);
  await until(async () => (await get("/payments")).some(({ id, status, amountRefunded }) => id === payment.id && status === "partially_refunded" && amountRefunded === 2000), "the refund");
  const note = (await web("POST", `/invoices/${invoice.id}/credit-notes`, { json: { amount: 1000, reason: "Goodwill" } })).json;
  assert.ok((await get("/credit-notes")).some(({ id }) => id === note.id));
});

test("attach a file, and get the same bytes back", async () => {
  const { body, headers } = form([["file", "receipt.pdf", pdf("smoke"), "application/pdf"]]);
  const { json: { id } } = await web("POST", `/invoices/${invoice.id}/attachments`, { body, headers });
  assert.deepEqual(await download((await web("GET", `/attachments/${id}`)).location), pdf("smoke"));
});

// Only that it's registered: deliveries go to public addresses, and none of them is ours.
test("register a webhook endpoint, and remove it", { skip: process.env.E2E_OFFLINE && "no internet" }, async () => {
  const { json: endpoint } = await web("POST", "/webhook-endpoints", { json: { url: "https://example.com/hooks/duebird", events: ["invoice.paid"] } });
  assert.ok(endpoint.signingSecret);
  assert.ok((await get("/webhook-endpoints")).some(({ id, status }) => id === endpoint.id && status === "active"));
  assert.equal((await web("DELETE", `/webhook-endpoints/${endpoint.id}`)).status, 204);
});

test("run a report and an export", async () => {
  const { json: report } = await web("POST", "/reports", { json: { name: "All", columns: ["invoice_number", "customer_name", "total"], filters: { status: ["paid"] } } });
  const link = await until(async () => (await web("GET", `/reports/${report.id}/latest`)).location, "the report");
  assert.match((await download(link)).toString(), /"Nile Design","57\.00"/);
  const { json: { id } } = await web("POST", "/exports", { json: { dataset: "customers" } });
  const { downloadUrl } = await until(async () => {
    const job = await get(`/exports/${id}`);
    return job.status === "done" && job;
  }, "the export");
  assert.match((await download(downloadUrl)).toString(), /Nile Design/);
});
