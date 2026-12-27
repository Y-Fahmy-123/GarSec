// Sprint 5 with nothing faked but the provider: a refund from the API's row to the
// provider and back, by way of the scheduler and worker-money. And the races, over
// HTTP. TC-RFD-1.1, TC-RFD-1.3, TC-CRN-1.1, TC-CRN-1.2, TC-X.13. app/compose.yaml only.
import { before, test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { address, API, call, createUser, mailed, password, PROVIDER, sql, unique } from "../support/environment.js";
import { claimsOf, createUserWithApp, withPassword } from "../support/browser.js";

const owner = { email: `refunder-${unique}@example.test`, password: password() };
// A colleague who never set up an authenticator app.
const accountant = { email: `bookkeeper-${unique}@example.test`, password: password() };
const DUE = 5700; // 50.00 and the mock tax provider's 14%
let org, token, withoutMfa;

async function send(path, body, { as = token, key = randomUUID() } = {}) {
  const res = await fetch(`${API}/v1/orgs/${org}${path}`, {
    method: "POST", body: JSON.stringify(body), headers: { "content-type": "application/json", authorization: `Bearer ${as}`, "idempotency-key": key } });
  return { status: res.status, json: await res.json().catch(() => undefined) };
}
async function until(read, wanted, what, seconds = 45) {
  for (let i = 0; i < seconds * 5; i += 1) {
    if (await read() === wanted) return;
    await sleep(200);
  }
  assert.fail(`${what} never became ${wanted}: ${await read()}`);
}
const invoiceOf = async (id) => (await call("GET", `/v1/orgs/${org}/invoices/${id}`, { token })).json;

// Sent by the worker and paid on the provider's page.
async function paid() {
  const email = `payer-${randomUUID().slice(0, 8)}@example.test`;
  const customer = (await send("/customers", { name: "Payer", email })).json;
  const { id } = (await send("/invoices", { customerId: customer.id, dueDate: "2027-01-31", lineItems: [{ description: "Work", quantity: 1, unitAmount: 5000 }] })).json;
  assert.equal((await send(`/invoices/${id}/send`)).status, 202);
  const payToken = await mailed(email, /\/pay#token=([\w-]{43})/);
  await until(async () => (await invoiceOf(id)).status, "sent", "the invoice");
  const { json: { redirectUrl } } = await call("POST", `/v1/pay/${payToken}/checkout`, { ip: address() });
  assert.ok(redirectUrl.startsWith(PROVIDER));
  await fetch(`${redirectUrl}/pay`, { method: "POST", redirect: "manual" });
  await until(async () => (await invoiceOf(id)).status, "paid", "the invoice");
  const paymentId = sql(`SELECT p.public_id FROM payments p JOIN invoices i ON i.id = p.invoice_id WHERE i.public_id = '${id}'`);
  return { id, paymentId, customerId: customer.id };
}
const paymentState = (id) => sql(`SELECT status FROM payments WHERE public_id = '${id}'`);

before(async () => {
  const app = await createUserWithApp({ ...owner, firstName: "R", lastName: "R" });
  token = (await withPassword(owner, { app, acr: "mfa" })).token;
  const subject = claimsOf(token).sub;
  const colleague = await createUser("duebird", { ...accountant, firstName: "B", lastName: "B" });
  withoutMfa = (await withPassword(accountant)).token;
  assert.deepEqual([claimsOf(token).acr, claimsOf(withoutMfa).acr === "mfa"], ["mfa", false]);
  org = sql(`WITH o AS (INSERT INTO organizations (name) VALUES ('Refunder ${unique}') RETURNING id, public_id),
    u AS (INSERT INTO users (keycloak_subject, email, display_name) VALUES ('${subject}', '${owner.email}', 'R') RETURNING id),
    m AS (INSERT INTO memberships (organization_id, user_id, role) SELECT o.id, u.id, 'owner' FROM o, u) SELECT public_id FROM o`).split("\n")[0];
  sql(`WITH u AS (INSERT INTO users (keycloak_subject, email, display_name) VALUES ('${colleague}', '${accountant.email}', 'B') RETURNING id)
    INSERT INTO memberships (organization_id, user_id, role) SELECT o.id, u.id, 'accountant' FROM organizations o, u WHERE o.public_id = '${org}'`);
});

test("two partial refunds of one payment both reach the provider, once each", async () => {
  const { paymentId } = await paid();
  const [body, key] = [{ amount: 2000, reason: "Damaged goods" }, randomUUID()];
  const first = await send(`/payments/${paymentId}/refunds`, body, { key });
  assert.deepEqual([first.status, first.json.status], [201, "pending"]);
  assert.deepEqual((await send(`/payments/${paymentId}/refunds`, body, { key })).json, first.json);
  await until(() => paymentState(paymentId), "partially_refunded", "the payment");
  assert.equal((await send(`/payments/${paymentId}/refunds`, { ...body, amount: DUE - 2000 })).status, 201);
  await until(() => paymentState(paymentId), "refunded", "the payment");
  assert.equal(sql(`SELECT count(DISTINCT r.provider_refund_id) || ' ' || sum(r.amount) FROM refunds r JOIN payments p ON p.id = r.payment_id
                    WHERE p.public_id = '${paymentId}' AND r.status = 'succeeded'`), `2 ${DUE}`);
});

test("simultaneous refunds and credit notes never pass their limits, and a key works once", async () => {
  const { id, paymentId, customerId } = await paid();
  const refused = await send(`/payments/${paymentId}/refunds`, { amount: 1, reason: "Damaged goods" }, { as: withoutMfa });
  assert.deepEqual([refused.status, refused.json.code], [401, "mfa_required"]);
  const burst = (path, amount, key) => Promise.all(Array.from({ length: 10 }, () => send(path, { amount, reason: "Goodwill" }, { key })));
  const refunds = await burst(`/payments/${paymentId}/refunds`, 1000);
  assert.deepEqual(refunds.map(({ status }) => status).sort(), [...Array(5).fill(201), ...Array(5).fill(409)]);
  const same = await burst(`/invoices/${id}/credit-notes`, 700, randomUUID());
  assert.deepEqual([[...new Set(same.map(({ status }) => status))], new Set(same.map(({ json }) => json.id)).size], [[201], 1]);
  const notes = await burst(`/invoices/${id}/credit-notes`, 1000);
  assert.deepEqual(notes.map(({ status }) => status).sort(), [...Array(5).fill(201), ...Array(5).fill(409)]);
  assert.equal((await invoiceOf(id)).amountCredited, DUE);
  assert.equal((await call("GET", `/v1/orgs/${org}/customers/${customerId}`, { token })).json.creditBalance, DUE);
});

test("requests at the same moment can't pass the daily limit together", async () => {
  const { paymentId } = await paid();
  const before = Number(sql(`SELECT count(*) FROM refunds r JOIN organizations o ON o.id = r.organization_id WHERE o.public_id = '${org}'`));
  const answers = await Promise.all(Array.from({ length: 40 }, () => send(`/payments/${paymentId}/refunds`, { amount: 1, reason: "Goodwill" })));
  assert.deepEqual([201, 429].map((status) => answers.filter((answer) => answer.status === status).length), [20 - before, 20 + before]);
});
