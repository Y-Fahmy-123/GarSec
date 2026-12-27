// Sprint 6 with every service real but the vendors: receipts through the file store and
// its gateway, events to an endpoint, and reminders by email and text. TC-ATT-1.3,
// TC-WHK-1.1, TC-REM-2.2, TC-X.13. app/compose.yaml only.
import { before, test } from "node:test";
import assert from "node:assert/strict";
import { randomInt, randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { address, API, call, createUser, FILES, inbox, inService, mailed, password, sql, unique } from "../support/environment.js";
import { withPassword } from "../support/browser.js";
import { pdf } from "../support/images.js";
import { form } from "../support/world.js";

const owner = { email: `receipts-${unique}@example.test`, password: password() };
let org, other, token;

const api = async (method, path, body) => {
  const res = await call(method, `/v1/orgs/${org}${path}`, { token, body });
  assert.ok(res.status < 300, `${method} ${path}: ${res.status} ${res.text}`);
  return res.json;
};
async function until(read, what) {
  for (let i = 0; i < 225; i += 1) {
    const found = await read();
    if (found) return found;
    await sleep(200);
  }
  return assert.fail(`never happened: ${what}`);
}
const statusOf = async (id) => (await api("GET", `/invoices/${id}`)).status;
const phone = () => `+2010${randomInt(10_000_000, 99_999_999)}`;
async function sent(contact = {}) {
  const email = `payer-${randomUUID().slice(0, 8)}@example.test`;
  const customer = await api("POST", "/customers", { name: "Payer", email, phone: phone(), ...contact });
  const { id, number } = await api("POST", "/invoices", { customerId: customer.id, dueDate: "2027-01-31", lineItems: [{ description: "Work", quantity: 1, unitAmount: 5000 }] });
  await api("POST", `/invoices/${id}/send`);
  await until(async () => await statusOf(id) === "sent", "the invoice goes out");
  return { id, number, email, phone: customer.phone };
}
const remind = (id, body) => call("POST", `/v1/orgs/${org}/invoices/${id}/reminders`, { token, body });
const messageOf = (id, channel) => sql(`SELECT m.public_id FROM reminder_messages m JOIN reminders r ON r.id = m.reminder_id JOIN invoices i ON i.id = r.invoice_id
  WHERE i.public_id = '${id}' AND m.channel = '${channel}' ORDER BY m.id DESC LIMIT 1`);
// The text message, as the mock provider got it.
const texted = (id) => JSON.parse(inService("sms-provider", "node", "-e",
  `fetch('http://127.0.0.1:8080/v1/messages?reference=${id}', { headers: { authorization: 'Bearer ' + process.env.API_KEY } }).then(r => r.text()).then(t => console.log(t))`)).messages[0];
const ask = (task) => inService("scheduler", "python", "-c", `from src.beat import app; app.send_task('general.${task}', queue='general')`);

before(async () => {
  const subject = await createUser("duebird", { ...owner, firstName: "R", lastName: "W" });
  [org] = sql(`WITH o AS (INSERT INTO organizations (name) VALUES ('Receipts ${unique}') RETURNING id, public_id),
    u AS (INSERT INTO users (keycloak_subject, email, display_name) VALUES ('${subject}', '${owner.email}', 'R') RETURNING id),
    m AS (INSERT INTO memberships (organization_id, user_id, role) SELECT o.id, u.id, 'owner' FROM o, u) SELECT public_id FROM o`).split("\n");
  [other] = sql(`INSERT INTO organizations (name) VALUES ('Other ${unique}') RETURNING public_id`).split("\n");
  ({ token } = await withPassword(owner));
});

test("a receipt, from upload to download to gone", async () => {
  const invoice = await api("POST", "/invoices", {
    customerId: (await api("POST", "/customers", { name: "X" })).id, dueDate: "2027-01-31", lineItems: [{ description: "Work", quantity: 1, unitAmount: 1 }] });
  const { body, headers } = form([["file", "../فاتورة.html", pdf("hello"), "text/html"]]);
  const uploaded = await fetch(`${API}/v1/orgs/${org}/invoices/${invoice.id}/attachments`, { method: "POST", body, headers: { ...headers, authorization: `Bearer ${token}` } });
  const attachment = await uploaded.json();
  assert.deepEqual([uploaded.status, attachment.contentType, attachment.fileName], [201, "application/pdf", "فاتورة.html.pdf"]);

  const path = `/v1/orgs/${org}/attachments/${attachment.id}`;
  const open = () => fetch(API + path, { redirect: "manual", headers: { authorization: `Bearer ${token}` } });
  const link = (await open()).headers.get("location");
  assert.ok(link.startsWith(`${FILES}/duebird/receipts/${org}/`));
  const file = await fetch(link);
  assert.deepEqual(Buffer.from(await file.arrayBuffer()), pdf("hello"));
  assert.equal(file.headers.get("content-type"), "application/pdf");
  assert.equal(file.headers.get("x-content-type-options"), "nosniff");
  assert.match(file.headers.get("content-disposition"), /^attachment; filename="______\.html\.pdf"; filename\*=UTF-8''%D9%81/);

  const statusAt = async (url) => {
    const res = await fetch(url);
    await res.arrayBuffer();
    return res.status;
  };
  // The signature is for this one file and these headers.
  for (const [what, url] of [["another organization's folder", link.replace(org, other)], ["shown as a page", link.replace("attachment", "inline")], ["unsigned", link.split("?")[0]]]) {
    assert.ok([403, 404].includes(await statusAt(url)), what);
  }
  assert.equal((await call("GET", path.replace(org, other), { token })).status, 404);
  assert.equal((await call("DELETE", path, { token })).status, 204);
  assert.equal((await open()).status, 404);
  assert.ok([403, 404].includes(await statusAt(link))); // the file is gone, not only the row
});

test("the API's account in the file store deletes receipts and nothing else", () => {
  const attempt = (kind) => inService("api", "node", "-e", `
    import("/app/src/files/signature.js").then(async ({ signedHeaders }) => {
      const target = process.env.FILES_URL + "/duebird/${kind}/${org}/${randomUUID()}";
      const headers = signedHeaders({ method: "DELETE", target, accessKey: "duebird-api", secretKey: process.env.FILES_PASSWORD });
      console.log((await fetch(target, { method: "DELETE", headers })).status);
    })`);
  assert.deepEqual(["receipts", "logos", "pdfs"].map(attempt), ["204", "403", "403"]);
});

test("an endpoint inside Duebird is refused at registration, and again at every delivery", async () => {
  const register = (url) => call("POST", `/v1/orgs/${org}/webhook-endpoints`, { token, body: { url, events: ["invoice.sent"] } });
  for (const url of ["https://api/", "https://postgres/", "https://127.0.0.1/", "https://169.254.169.254/"]) assert.deepEqual([(await register(url)).status], [400], url);
  // As if its name had led somewhere else on that day.
  sql(`INSERT INTO webhook_endpoints (organization_id, url, events, secret_salt, created_by)
       SELECT o.id, 'https://api/', '{invoice.sent}', decode(repeat('ab', 32), 'hex'), m.user_id FROM organizations o JOIN memberships m ON m.organization_id = o.id WHERE o.public_id = '${org}'`);
  await sent();
  const state = () => sql(`SELECT d.status || ' ' || d.attempts || ' ' || d.last_error FROM webhook_deliveries d JOIN organizations o ON o.id = d.organization_id WHERE o.public_id = '${org}'`);
  await until(() => state() === "pending 1 address_refused", "the first attempt"); // on the scheduler's own clock
  sql("UPDATE webhook_deliveries SET next_attempt_at = now()");
  await until(() => state() === "pending 2 address_refused", "the second");
  sql("UPDATE webhook_endpoints SET status = 'deleted'");
});

test("a reminder by email and by text, each with a link that pays, and none once it's paid", async () => {
  const invoice = await sent();
  const extra = `boss-${randomUUID().slice(0, 8)}@example.test`;
  assert.equal((await remind(invoice.id, { channels: ["email", "sms"], extraRecipients: [extra] })).status, 202);
  const [mine, theirs] = await Promise.all([mailed(invoice.email, /reminder[\s\S]*\/pay#token=([\w-]{43})/), mailed(extra, /reminder[\s\S]*\/pay#token=([\w-]{43})/)]);
  const { to, text } = await until(() => texted(messageOf(invoice.id, "sms")), "the text message");
  assert.equal(to, invoice.phone);
  assert.match(text, new RegExp(`${invoice.number}, USD 57\\.00, due 2027-01-31`));
  const byText = /#token=([\w-]{43})$/.exec(text)[1];
  assert.equal(new Set([mine, theirs, byText]).size, 3);
  for (const payToken of [mine, theirs, byText]) assert.equal((await call("GET", `/v1/pay/${payToken}`, { ip: address() })).json.number, invoice.number);

  const { json: { redirectUrl } } = await call("POST", `/v1/pay/${byText}/checkout`, { ip: address() });
  await fetch(`${redirectUrl}/pay`, { method: "POST", redirect: "manual" });
  await until(async () => await statusOf(invoice.id) === "paid", "the payment");
  for (const payToken of [mine, byText]) assert.equal((await call("GET", `/v1/pay/${payToken}`, { ip: address() })).status, 404);
  assert.equal((await remind(invoice.id, { channels: ["email"] })).json.code, "nothing_to_remind");
});

test("the schedule reminds of a late invoice once, however often the scheduler asks", async () => {
  await api("PUT", "/reminder-settings", { enabled: true, daysAfterDue: [3], channels: ["email"] });
  const [late, paid] = [await sent(), await sent()];
  sql(`UPDATE invoices SET due_date = (now() AT TIME ZONE 'UTC')::date - 3 WHERE public_id IN ('${late.id}', '${paid.id}')`);
  sql(`UPDATE invoices SET status = 'paid', amount_paid = total WHERE public_id = '${paid.id}'`);
  for (let i = 0; i < 3; i += 1) ask("plan_reminders");
  await mailed(late.email, /isn't paid yet/);
  await sleep(1_500);
  assert.deepEqual([(await inbox(late.email)).length, (await inbox(paid.email)).length], [2, 1]); // the invoice, and one reminder
});

test("requests at the same moment send one reminder, and can't pass the limit on text messages together", async () => {
  const invoice = await sent();
  const same = await Promise.all(Array.from({ length: 10 }, () => remind(invoice.id, { channels: ["sms"] })));
  assert.deepEqual([202, 409].map((status) => same.filter((answer) => answer.status === status).length), [1, 9]);
  const invoices = await Promise.all(Array.from({ length: 12 }, () => sent()));
  const used = () => Number(sql(`SELECT count(*) FROM reminder_messages m JOIN organizations o ON o.id = m.organization_id WHERE o.public_id = '${org}' AND m.channel = 'sms'`));
  sql(`INSERT INTO reminder_messages (organization_id, reminder_id, channel, recipient, status) SELECT r.organization_id, r.id, 'sms', '+2011' || (10000000 + n), 'sent'
       FROM reminders r JOIN invoices i ON i.id = r.invoice_id, generate_series(1, ${195 - used()}) n WHERE i.public_id = '${invoice.id}'`);
  const answers = await Promise.all(invoices.map(({ id }) => remind(id, { channels: ["sms"] })));
  assert.deepEqual([202, 409].map((status) => answers.filter((answer) => answer.status === status).length), [5, 7]);
  assert.equal(used(), 200);
});
