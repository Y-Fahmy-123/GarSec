// Credit notes. TC-CRN-1.1 to 1.3 (T-MON-09, 27), and what each database role may
// do with refunds and credit notes (T-MON-20). Locks between real connections are
// tested in services/worker/test/test_refunds.py.
import { after, before, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createRepositories } from "../../src/db/repositories.js";
import { startWorld } from "../support/world.js";

const TOTAL = 2500; // what invoiceFields adds up to
let world, a, b, token;
before(async () => {
  world = await startWorld();
  ({ a, b } = await world.populate());
  token = await world.signIn(a.accountant);
  for (const org of [a, b]) org.internalId = String((await world.db.inspect("SELECT id FROM organizations WHERE public_id = $1", [org.id]))[0].id);
});
beforeEach(() => world.db.inspect("DELETE FROM credit_notes"));
after(() => world.close());

const invoiced = async ({ org = a, status = "sent", paid = 0, customerId } = {}) => {
  const invoice = await world.addInvoice(org, { customerId });
  await world.db.inspect("UPDATE invoices SET status = $2, amount_paid = $3, issued_at = now() WHERE public_id = $1", [invoice.id, status, paid]);
  return invoice;
};
const credit = (invoiceId, amount, { as = token, org = a, key = randomUUID(), reason = "Goodwill", headers = { "idempotency-key": key } } = {}) =>
  world.call("POST", `/v1/orgs/${org.id}/invoices/${invoiceId}/credit-notes`, { token: as, body: { amount, reason }, headers });
// [status, credited, still due, the customer's balance]
const stateOf = async ({ id, customerId }) => {
  const { json: invoice } = await world.call("GET", `/v1/orgs/${a.id}/invoices/${id}`, { token });
  const { json: customer } = await world.call("GET", `/v1/orgs/${a.id}/customers/${customerId}`, { token });
  return [invoice.status, invoice.amountCredited, invoice.amountDue, customer.creditBalance];
};
const notes = () => world.db.inspect("SELECT * FROM credit_notes ORDER BY id");

test("on an unpaid invoice it lowers what is owed, and gives the customer nothing", async () => {
  const invoice = await invoiced();
  const { status, json } = await credit(invoice.id, 1000);
  assert.equal(status, 201);
  assert.deepEqual([json.invoiceId, json.amount], [invoice.id, 1000]);
  assert.deepEqual(await stateOf(invoice), ["sent", 1000, 1500, 0]);
  // Credited in full, nothing is due, but it doesn't become paid: no money came in (ADR-001).
  await credit(invoice.id, 1500);
  assert.deepEqual(await stateOf(invoice), ["sent", TOTAL, 0, 0]);
});

test("on a paid invoice it becomes the customer's credit", async () => {
  const invoice = await invoiced({ status: "paid", paid: TOTAL });
  assert.equal((await credit(invoice.id, 1000)).status, 201);
  assert.deepEqual(await stateOf(invoice), ["paid", 1000, 0, 1000]);
  const another = await invoiced({ status: "paid", paid: TOTAL, customerId: invoice.customerId });
  await credit(another.id, 200);
  assert.deepEqual(await stateOf(another), ["paid", 200, 0, 1200]);
});

test("on a partly paid invoice the debt goes first, and only the rest becomes credit", async () => {
  const invoice = await invoiced({ status: "partially_paid", paid: 1000 });
  await credit(invoice.id, 500);
  assert.deepEqual(await stateOf(invoice), ["partially_paid", 500, 1000, 0]);
  await credit(invoice.id, 1300);
  assert.deepEqual(await stateOf(invoice), ["partially_paid", 1800, 0, 300]);
  assert.deepEqual((await notes()).map(({ customer_credit: part }) => Number(part)), [0, 300]);
});

test("credit notes never add up to more than the invoice (SC-CRN-1.1, AB-33)", async () => {
  for (const [status, paid] of [["sent", 0], ["paid", TOTAL]]) {
    const invoice = await invoiced({ status, paid });
    const over = await credit(invoice.id, TOTAL + 1);
    assert.deepEqual([over.status, over.json.code], [409, "credit_too_large"]);
    assert.equal((await credit(invoice.id, 2000)).status, 201);
    assert.equal((await credit(invoice.id, 501)).status, 409);
    assert.equal((await credit(invoice.id, 500)).status, 201);
    assert.equal((await credit(invoice.id, 1)).status, 409);
    assert.deepEqual(await stateOf(invoice), [status, TOTAL, 0, paid]);
  }
});

test("20 at once stop at the invoice's total", async () => {
  const invoice = await invoiced({ status: "paid", paid: TOTAL });
  const answers = await Promise.all(Array.from({ length: 20 }, () => credit(invoice.id, 300)));
  assert.equal(answers.filter(({ status }) => status === 201).length, 8);
  assert.deepEqual(await stateOf(invoice), ["paid", 2400, 0, 2400]);
});

test("if any part fails, all of it does", async () => {
  const invoice = await invoiced({ status: "paid", paid: TOTAL });
  await world.db.inspect("UPDATE customers SET credit_balance = 99999999999 WHERE public_id = $1", [invoice.customerId]);
  assert.equal((await credit(invoice.id, 2)).json.code, "credit_balance_full");
  assert.deepEqual(await stateOf(invoice), ["paid", 0, 0, 99_999_999_999]);
  // The last step of the transaction fails, after the money was moved.
  await world.db.inspect("ALTER TABLE idempotency_keys ADD CONSTRAINT broken CHECK (answer IS NULL) NOT VALID");
  try {
    assert.equal((await credit(invoice.id, 1)).status, 500);
  } finally {
    await world.db.inspect("ALTER TABLE idempotency_keys DROP CONSTRAINT broken");
  }
  assert.deepEqual(await stateOf(invoice), ["paid", 0, 0, 99_999_999_999]);
  assert.equal((await notes()).length, 0);
});

test("a draft, a void invoice and a deleted customer's paid one can't be credited", async () => {
  for (const status of ["draft", "void"]) assert.equal((await credit((await invoiced({ status })).id, 1)).json.code, "invoice_not_creditable", status);
  const [paid, unpaid] = [await invoiced({ status: "paid", paid: TOTAL }), await invoiced()];
  for (const { customerId } of [paid, unpaid]) {
    assert.equal((await world.call("DELETE", `/v1/orgs/${a.id}/customers/${customerId}`, { token: await world.signIn(a.owner) })).status, 204);
  }
  assert.equal((await credit(paid.id, 1)).json.code, "customer_deleted");
  assert.equal((await credit(unpaid.id, 1)).status, 201); // there's still a debt to lower
});

test("a repeat gives the first answer and no second credit (SC-CRN-1.2)", async () => {
  const invoice = await invoiced({ status: "paid", paid: TOTAL });
  const key = randomUUID();
  const answers = await Promise.all(Array.from({ length: 5 }, () => credit(invoice.id, 400, { key })));
  answers.push(await credit(invoice.id, 400, { key }));
  for (const { status, json } of answers) assert.deepEqual([status, json], [201, answers[0].json]);
  assert.deepEqual(await stateOf(invoice), ["paid", 400, 0, 400]);
  for (const res of [await credit(invoice.id, 401, { key }), await credit(invoice.id, 400, { key, reason: "Something else" }), await credit((await invoiced()).id, 400, { key })]) {
    assert.deepEqual([res.status, res.json.code], [409, "idempotency_key_reused"]);
  }
  assert.equal((await credit(invoice.id, 400, { headers: {} })).status, 400);
  assert.equal((await notes()).length, 1);
});

test("an organization issues at most 50 a day, and the owners hear when it does (SC-CRN-1.2)", async () => {
  const invoice = await invoiced();
  await world.db.inspect(`INSERT INTO credit_notes (organization_id, invoice_id, amount, customer_credit, reason, created_by)
    SELECT organization_id, id, 1, 0, 'Goodwill', created_by FROM invoices, generate_series(1, 49) WHERE public_id = $1`, [invoice.id]);
  const answers = await Promise.all([1, 2, 3].map((amount) => credit(invoice.id, amount)));
  assert.deepEqual(answers.map(({ status }) => status).sort(), [201, 429, 429]);
  assert.match((await world.mailTo(a.owner, "moneyNotice")).change, /50 credit notes/);
  assert.ok(world.logs.some(({ event, alert }) => event === "credit_note.limit" && alert));
  await world.db.inspect("UPDATE credit_notes SET created_at = created_at - interval '24 hours'");
  assert.equal((await credit(invoice.id, 5)).status, 201);
});

test("the open checkout for the old amount is closed, here and at the provider (SC-PAY-1.3)", async () => {
  const invoice = await world.addInvoice(a);
  const { payToken } = await world.deliver(invoice.id);
  const checkout = async () => world.mock.state.sessions[(await world.call("POST", `/v1/pay/${payToken}/checkout`)).json.redirectUrl.split("/").at(-1)];
  const old = await checkout();
  assert.equal((await credit(invoice.id, 1000)).status, 201);
  await world.until(() => old.status === "expired", "the provider expires it");
  assert.equal((await checkout()).amount, 1500);
});

test("the list is the organization's own, oldest first, a page at a time", async () => {
  const [mine, theirs] = [await invoiced(), await invoiced({ org: b })];
  const made = [];
  for (const amount of [1, 2, 3]) made.push((await credit(mine.id, amount)).json);
  const { json: foreign } = await credit(theirs.id, 9, { org: b, as: await world.signIn(b.accountant) });
  const list = async (query = "", as = token) => world.call("GET", `/v1/orgs/${a.id}/credit-notes${query}`, { token: as });
  assert.deepEqual((await list("", await world.signIn(a.viewer))).json, made);
  assert.deepEqual((await list("?limit=2")).json, made.slice(0, 2));
  assert.deepEqual((await list(`?limit=2&cursor=${made[1].id}`)).json, made.slice(2));
  for (const query of [`?cursor=${foreign.id}`, `?cursor=${randomUUID()}`, "?limit=0", "?status=paid"]) assert.equal((await list(query)).status, 400, query);
});

// RA-004. This records a gap that was accepted, and checks no guard, because none
// may exist: SC-CRN-1.3 isn't met in v1.0. The test plan wants the build to fail
// once the acceptance ends ("Known gaps" in security/test-plan/README.md). Then the
// risk is accepted again or fixed. Don't just move the date.
test("RA-004: a full credit note and a full refund of the same invoice both succeed, while that is accepted", async () => {
  const invoice = await invoiced({ status: "paid", paid: TOTAL });
  const [{ public_id: paymentId }] = await world.pay(invoice.id, "succeeded", TOTAL);
  assert.equal((await credit(invoice.id, TOTAL)).status, 201);
  const refund = await world.call("POST", `/v1/orgs/${a.id}/payments/${paymentId}/refunds`, {
    token: await world.signIn(a.accountant, { mfaAge: 5 }), body: { amount: TOTAL, reason: "Goodwill" }, headers: { "idempotency-key": randomUUID() } });
  assert.equal(refund.status, 201);

  const register = await readFile(new URL("../../../../../security/risk-register.md", import.meta.url), "utf8");
  const [entry] = /### RA-004 [\s\S]*?(?=\n### |$)/.exec(register);
  assert.match(entry, /\| Status \| Active \|/);
  const [, expires] = /\| Expires on \| (\d{4}-\d\d-\d\d)/.exec(entry);
  assert.ok(new Date().toISOString().slice(0, 10) <= expires, `the acceptance of RA-004 ended on ${expires}`);
});

// --- The database's own rules ---

async function as(role, org, text, values = []) {
  const client = await world.db.poolFor(role).connect();
  try {
    await client.query("BEGIN");
    if (org) await client.query("SELECT set_config('app.current_org', $1, true)", [org.internalId]);
    return (await client.query(text, values)).rows;
  } finally {
    await client.query("ROLLBACK");
    client.release();
  }
}

test("money moves through the functions only, whoever asks (T-MON-20)", async () => {
  const invoice = await invoiced({ status: "paid", paid: TOTAL });
  const [{ public_id: paymentId }] = await world.pay(invoice.id, "succeeded", TOTAL);
  const [{ id: refundId }] = await world.db.inspect(`INSERT INTO refunds (organization_id, payment_id, amount, reason, requested_by, via_api_token)
    SELECT p.organization_id, p.id, 100, 'Goodwill', i.created_by, false FROM payments p JOIN invoices i ON i.id = p.invoice_id WHERE p.public_id = $1 RETURNING public_id AS id`, [paymentId]);
  // Controls: the ways that are allowed.
  assert.equal((await as("duebird_api", a, "SELECT outcome FROM issue_credit_note($1, 1, 'Goodwill', 1)", [invoice.id]))[0].outcome, "issued");
  assert.equal((await as("duebird_recon", a, "SELECT settle_refund($1, 'succeeded', 're_1') AS done", [refundId]))[0].done, true);
  for (const [role, text] of [
    ["duebird_api", "INSERT INTO refunds (amount) VALUES (1)"], ["duebird_api", "UPDATE refunds SET status = 'failed'"], ["duebird_api", "DELETE FROM refunds"],
    ["duebird_api", "INSERT INTO credit_notes (amount) VALUES (1)"], ["duebird_api", "UPDATE credit_notes SET amount = 1"], ["duebird_api", "DELETE FROM credit_notes"],
    ["duebird_api", "UPDATE invoices SET amount_credited = 1"], ["duebird_api", "UPDATE customers SET credit_balance = 1"],
    ["duebird_api", "UPDATE payments SET status = 'refunded'"], ["duebird_api", `SELECT settle_refund('${refundId}', 'failed', NULL)`],
    ["duebird_api", "SELECT take_due_refunds(1)"], ["duebird_api", "DELETE FROM idempotency_keys"], ["duebird_api", "UPDATE idempotency_keys SET fingerprint = ''"],
    ["duebird_recon", `SELECT * FROM request_refund('${paymentId}', 1, 'Goodwill', 1, false)`], ["duebird_recon", "UPDATE refunds SET amount = 1"],
    ["duebird_recon", "UPDATE refunds SET status = 'succeeded'"], ["duebird_recon", "SELECT reason FROM refunds"], ["duebird_recon", "SELECT * FROM credit_notes"],
    ["duebird_recon", "INSERT INTO refunds (amount) VALUES (1)"],
    ...["duebird_worker", "duebird_payments"].flatMap((role) => [
      [role, "SELECT * FROM refunds"], [role, "SELECT * FROM credit_notes"], [role, "SELECT * FROM idempotency_keys"],
      [role, `SELECT settle_refund('${refundId}', 'failed', NULL)`], [role, `SELECT * FROM issue_credit_note('${invoice.id}', 1, 'Goodwill', 1)`], [role, `SELECT * FROM request_refund('${paymentId}', 1, 'Goodwill', 1, false)`]]),
  ]) await assert.rejects(as(role, a, text), /permission denied/, `${role}: ${text}`);

  // Even with the grant, the trigger refuses, and nobody can pass the total.
  await world.db.inspect("GRANT UPDATE (amount_credited) ON invoices TO duebird_api");
  try {
    await assert.rejects(as("duebird_api", a, "UPDATE invoices SET amount_credited = 1 WHERE public_id = $1", [invoice.id]), /only a credit note/);
  } finally {
    await world.db.inspect("REVOKE UPDATE (amount_credited) ON invoices FROM duebird_api");
  }
  await assert.rejects(world.db.inspect("UPDATE invoices SET amount_credited = total + 1 WHERE public_id = $1", [invoice.id]), /credited_within_total/);
});

test("the functions stay inside the organization, and need one", async () => {
  const invoice = await invoiced({ org: b, status: "paid", paid: TOTAL });
  const [{ public_id: paymentId }] = await world.pay(invoice.id, "succeeded", TOTAL);
  const calls = [
    ["SELECT outcome FROM issue_credit_note($1, 1, 'Goodwill', 1)", [invoice.id], "issued"], ["SELECT outcome FROM request_refund($1, 1, 'Goodwill', 1, false)", [paymentId], "requested"]];
  for (const [text, values, done] of calls) {
    assert.equal((await as("duebird_api", a, text, values))[0].outcome, "not_found");
    assert.equal((await as("duebird_api", b, text, values))[0].outcome, done); // control
    await assert.rejects(as("duebird_api", null, text, values));
  }
});

test("a refund is settled once, and only by its own organization's transaction", async () => {
  const invoice = await invoiced({ status: "paid", paid: TOTAL });
  const [{ public_id: paymentId }] = await world.pay(invoice.id, "succeeded", TOTAL);
  const { json: { id } } = await world.call("POST", `/v1/orgs/${a.id}/payments/${paymentId}/refunds`, {
    token: await world.signIn(a.accountant, { mfaAge: 5 }), body: { amount: 100, reason: "Goodwill" }, headers: { "idempotency-key": randomUUID() } });
  const settle = async (org, result) => (await as("duebird_recon", org, "SELECT settle_refund($1, $2, 're_x') AS done", [id, result]))[0].done;
  assert.equal(await settle(b, "succeeded"), false);
  assert.equal(await settle(a, "succeeded"), true); // rolled back
  await assert.rejects(settle(a, "pending"));
  await world.db.inspect("UPDATE refunds SET status = 'failed', finished_at = now() WHERE public_id = $1", [id]);
  assert.equal(await settle(a, "succeeded"), false);
});

test("row-level security and the repositories' own filters each hide B's rows from A", async () => {
  const foreign = await invoiced({ org: b, status: "paid", paid: TOTAL });
  const asB = await world.signIn(b.accountant, { mfaAge: 5 });
  const key = randomUUID();
  const { json: note } = await credit(foreign.id, 1, { org: b, as: asB, key });
  const [{ public_id: paymentId }] = await world.pay(foreign.id, "succeeded", TOTAL);
  await world.call("POST", `/v1/orgs/${b.id}/payments/${paymentId}/refunds`, { token: asB, body: { amount: 1, reason: "Goodwill" }, headers: { "idempotency-key": randomUUID() } });
  await credit((await invoiced()).id, 1);
  for (const table of ["refunds", "credit_notes", "idempotency_keys"]) {
    const owners = (await as("duebird_api", a, `SELECT organization_id FROM ${table}`)).map(({ organization_id: id }) => String(id));
    assert.ok(owners.every((id) => id === a.internalId), table);
    assert.ok((await as("duebird_api", b, `SELECT organization_id FROM ${table}`)).length > 0, table); // control
  }
  await assert.rejects(as("duebird_api", a, "INSERT INTO idempotency_keys (organization_id, key, fingerprint) VALUES ($1, $2, sha256('x'))", [b.internalId, randomUUID()]), /row-level security/);
  const asSuperuser = async (text, values) => ({ rows: await world.db.inspect(text, values) });
  const [mine, theirs] = [a, b].map((org) => createRepositories(asSuperuser, { organizationId: org.internalId }));
  for (const [repositories, found] of [[mine, false], [theirs, true]]) {
    assert.equal(!!await repositories.payments.find(paymentId), found);
    assert.equal(!!await repositories.creditNotes.find(note.id), found);
    assert.equal(!!await repositories.idempotency.find(key), found);
    assert.equal((await repositories.creditNotes.list({ limit: 100 })).some(({ publicId }) => publicId === note.id), found);
  }
});

test("a first answer can't be changed", async () => {
  const [invoice, key] = [await invoiced(), randomUUID()];
  await credit(invoice.id, 1, { key });
  assert.deepEqual(await as("duebird_api", a, "UPDATE idempotency_keys SET answer = '{}' WHERE key = $1 RETURNING id", [key]), []);
});
