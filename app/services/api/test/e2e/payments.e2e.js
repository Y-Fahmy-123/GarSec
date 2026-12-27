// Sprint 3 with nothing faked but the provider: the API, both workers, the
// scheduler's Redis user, PostgreSQL and Mailpit. TC-INV-2, TC-PAY-1 to 3. The
// races need real connections and real locks, so they're here too. app/compose.yaml only.
import { before, test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { sign } from "../../../../thirdparty/payment-provider/server.mjs";
import { address, API, call, createUser, inbox, inService, mailed, password, PROVIDER, sql, unique } from "../support/environment.js";
import { withPassword } from "../support/browser.js";

const owner = { email: `seller-${unique}@example.test`, password: password() };
const DUE = 5700; // 50.00 and the mock tax provider's 14%
let org, token;

const api = async (method, path, body) => {
  const res = await call(method, path, { token, body });
  assert.ok(res.status < 300, `${method} ${path}: ${res.status} ${res.text}`);
  return res.json;
};
async function until(read, wanted, what) {
  for (let i = 0; i < 100; i += 1) {
    if (await read() === wanted) return;
    await sleep(100);
  }
  assert.fail(`${what} never became ${wanted}: ${await read()}`);
}
const statusOf = async (id) => (await api("GET", `/v1/orgs/${org}/invoices/${id}`)).status;
async function draft() {
  const email = `payer-${randomUUID().slice(0, 8)}@example.test`;
  const customer = await api("POST", `/v1/orgs/${org}/customers`, { name: "Payer", email });
  const { id } = await api("POST", `/v1/orgs/${org}/invoices`, {
    customerId: customer.id, dueDate: "2027-01-31", lineItems: [{ description: "Work", quantity: 1, unitAmount: 5000 }] });
  return { id, email };
}
async function sent() {
  const invoice = await draft();
  await api("POST", `/v1/orgs/${org}/invoices/${invoice.id}/send`);
  invoice.payToken = await mailed(invoice.email, /\/pay#token=([\w-]{43})/);
  await until(() => statusOf(invoice.id), "sent", "the invoice");
  return invoice;
}
const checkout = ({ payToken }) => call("POST", `/v1/pay/${payToken}/checkout`, { ip: address() });
const payments = (id) => Number(sql(`SELECT count(*) FROM payments p JOIN invoices i ON i.id = p.invoice_id WHERE i.public_id = '${id}'`));
function deliver(sessionId, { eventId = `evt_${randomUUID()}`, paymentId = `pay_${randomUUID()}` } = {}) {
  const body = JSON.stringify({ id: eventId, type: "payment.succeeded", created: Math.floor(Date.now() / 1000),
    data: { paymentId, checkoutSessionId: sessionId, amount: DUE, currency: "USD" } });
  return fetch(`${API}/v1/webhooks/payments`, {
    method: "POST", body, headers: { "content-type": "application/json", "provider-signature": sign(body, process.env.PAYMENT_WEBHOOK_SECRET) } });
}

before(async () => {
  // The way in is tested in org-login.e2e.js. Here an owner is simply put in place.
  const subject = await createUser("duebird", { ...owner, firstName: "S", lastName: "S" });
  org = sql(`WITH o AS (INSERT INTO organizations (name) VALUES ('Seller ${unique}') RETURNING id, public_id),
    u AS (INSERT INTO users (keycloak_subject, email, display_name) VALUES ('${subject}', '${owner.email}', 'S') RETURNING id),
    m AS (INSERT INTO memberships (organization_id, user_id, role) SELECT o.id, u.id, 'owner' FROM o, u) SELECT public_id FROM o`).split("\n")[0];
  ({ token } = await withPassword(owner));
});

test("send, open, pay, paid", async () => {
  const invoice = await sent();
  const open = () => call("GET", `/v1/pay/${invoice.payToken}`, { ip: address() });
  const { json } = await open();
  assert.deepEqual([json.organizationName, json.amountDue, json.status], [`Seller ${unique}`, DUE, "sent"]);
  const { json: { redirectUrl } } = await checkout(invoice);
  assert.ok(redirectUrl.startsWith(PROVIDER));
  assert.match(await (await fetch(redirectUrl)).text(), /USD 57\.00/);
  assert.equal((await fetch(`${redirectUrl}/pay`, { method: "POST", redirect: "manual" })).status, 303);
  await until(() => statusOf(invoice.id), "paid", "the invoice");
  assert.equal((await open()).status, 404);
  assert.equal((await inbox(invoice.email)).length, 1);
});

test("a job that is lost or repeated still sends one email", async () => {
  const invoice = await draft();
  await api("POST", `/v1/orgs/${org}/invoices/${invoice.id}/send`);
  await until(() => statusOf(invoice.id), "sent", "the invoice");
  const lost = await draft();
  // As if the API had committed the row and Redis had then been down.
  sql(`INSERT INTO invoice_sends (organization_id, invoice_id, requested_by, recipient, next_attempt_at)
       SELECT organization_id, id, created_by, '${lost.email}', now() FROM invoices WHERE public_id = '${lost.id}'`);
  const sweep = "from src.beat import app; app.send_task('general.sweep_sends', queue='general')";
  for (let i = 0; i < 2; i += 1) inService("scheduler", "python", "-c", sweep);
  await until(() => statusOf(lost.id), "sent", "the lost one");
  await sleep(500);
  for (const { email } of [invoice, lost]) assert.equal((await inbox(email)).length, 1);
});

test("simultaneous checkouts, events and voids: one checkout, one payment, never paid and void", async () => {
  const invoice = await sent();
  const answers = await Promise.all(Array.from({ length: 6 }, () => checkout(invoice)));
  assert.deepEqual([...new Set(answers.map(({ status }) => status))], [200]);
  assert.equal(new Set(answers.map(({ json }) => json.redirectUrl)).size, 1);
  const event = { eventId: `evt_${randomUUID()}`, paymentId: `pay_${randomUUID()}` };
  const session = answers[0].json.redirectUrl.split("/").at(-1);
  assert.deepEqual((await Promise.all(Array.from({ length: 6 }, () => deliver(session, event)))).map(({ status }) => status), Array(6).fill(204));
  assert.deepEqual([await statusOf(invoice.id), payments(invoice.id)], ["paid", 1]);

  for (let i = 0; i < 4; i += 1) {
    const raced = await sent();
    const id = (await checkout(raced)).json.redirectUrl.split("/").at(-1);
    const [voided, delivered] = await Promise.all([call("POST", `/v1/orgs/${org}/invoices/${raced.id}/void`, { token }), deliver(id)]);
    assert.equal(delivered.status, 204);
    const status = await statusOf(raced.id);
    assert.equal(status, voided.status === 200 ? "void" : "paid");
    assert.equal(sql(`SELECT coalesce(p.held_reason, 'none') FROM payments p JOIN invoices i ON i.id = p.invoice_id WHERE i.public_id = '${raced.id}'`),
      status === "void" ? "invoice_void" : "none");
  }
});

test("reconciliation, on the scheduler's word, reports the payments the provider never saw", async () => {
  sql("DELETE FROM reconciliation_findings; DELETE FROM reconciliation_runs");
  sql("UPDATE payments SET created_at = created_at - interval '1 hour'");
  inService("scheduler", "python", "-c", "from src.beat import app; app.send_task('money.reconcile', queue='money')");
  await until(async () => sql("SELECT count(*) FROM reconciliation_runs"), "1", "the run");
  // The events signed by this test named payments that the provider doesn't have.
  assert.deepEqual(sql("SELECT DISTINCT kind FROM reconciliation_findings").split("\n"), ["only_ours"]);
  assert.equal(sql("SELECT count(*) FROM reconciliation_findings"), sql("SELECT count(*) FROM payments WHERE provider_payment_id LIKE 'pay\\_%-%'"));
});

test("only worker-money has the provider's key, and nobody else can read payments with theirs", () => {
  const has = (service) => inService(service, "env").includes(process.env.PAYMENT_PROVIDER_KEY);
  assert.deepEqual(["worker-money", "worker-general", "scheduler", "api"].map(has), [true, false, false, false]);
});
