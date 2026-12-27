// Paying an invoice and recording the result. TC-PAY-1.1 to 1.3, 2.1 to 2.3 and
// 3.2, TC-INV-2.1 (T-MON-01 to 08, T-MON-20 to 23). The provider is the mock, over
// HTTP. Locks between real connections are tested in test/e2e.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { parse } from "yaml";
import { createReconciliationWatchdog } from "../../src/payments/watchdog.js";
import { hashToken, newToken } from "../../src/random.js";
import { sign } from "../../../../thirdparty/payment-provider/server.mjs";
import { startWorld } from "../support/world.js";

const TOTAL = 2500; // what invoiceFields adds up to
let world, a, b, token;
before(async () => {
  world = await startWorld();
  ({ a, b } = await world.populate());
  token = await world.signIn(a.accountant);
});
after(() => world.close());

const issued = async (org = a) => {
  const invoice = await world.addInvoice(org);
  return { ...invoice, ...await world.deliver(invoice.id) };
};
const view = (payToken) => world.call("GET", `/v1/pay/${payToken}`);
const checkout = (payToken, options) => world.call("POST", `/v1/pay/${payToken}/checkout`, options);
const voidIt = (id) => world.call("POST", `/v1/orgs/${a.id}/invoices/${id}/void`, { token });
const row = async (table, id) => world.db.inspect(
  `SELECT t.* FROM ${table} t JOIN invoices i ON i.id = t.invoice_id WHERE i.public_id = $1 ORDER BY t.id`, [id]);
const stateOf = async (id) => {
  const [invoice] = await world.db.inspect("SELECT status, amount_paid FROM invoices WHERE public_id = $1", [id]);
  return [invoice.status, Number(invoice.amount_paid)];
};
// Opens a checkout and resolves to the provider's session.
const open = async (invoice) => {
  const { status, json, text } = await checkout(invoice.payToken);
  assert.equal(status, 200, text);
  return world.mock.state.sessions[json.redirectUrl.split("/").at(-1)];
};
let count = 0;
const eventFor = (session, { type = "payment.succeeded", id, ...data } = {}) => {
  count += 1;
  return { id: id ?? `evt_${count}`, type, created: Math.floor(Date.now() / 1000),
    data: { paymentId: `pay_${count}`, checkoutSessionId: session.id, amount: session.amount, currency: session.currency, ...data } };
};
const events = (id) => world.db.inspect("SELECT * FROM provider_events WHERE event_id = $1", [id]);

test("a pay token opens its own invoice, as PayerInvoice and no more (SC-INV-2.1, SC-PAY-1.2)", async () => {
  const [mine, theirs] = [await issued(), await issued(b)];
  const res = await view(mine.payToken);
  assert.equal(res.status, 200);
  assert.deepEqual(res.json, {
    number: mine.number, organizationName: "Nile Design", amountDue: TOTAL, currency: "USD", dueDate: mine.dueDate, lineItems: mine.lineItems, status: "sent" });
  assert.equal((await view(theirs.payToken)).json.organizationName, "Delta Foods");
  assert.ok(Buffer.from(newToken(), "base64url").length >= 16);
  for (const guess of [newToken(), mine.id, mine.payToken.slice(0, -1), `${mine.payToken}x`, hashToken(mine.payToken).toString("hex"), "x".repeat(43), "%00".repeat(43)]) {
    assert.equal((await view(guess)).status, 404, guess);
  }
});

test("a pay token opens nothing else", async () => {
  const { payToken, id } = await issued();
  const contract = parse(await readFile(new URL("../../../../../api/openapi.yaml", import.meta.url), "utf8"));
  const others = world.app._router.stack.filter((layer) => layer.route).flatMap(({ route }) => Object.keys(route.methods).map((method) => ({ method, path: route.path })))
    .filter(({ method, path }) => contract.paths[path.replace(/:(\w+)/g, "{$1}")]?.[method]?.security?.some((way) => way.session));
  assert.ok(others.length >= 20);
  for (const { method, path } of others) {
    const url = path.replace(":orgId", a.id).replace(":invoiceId", id).replace(/:\w+/g, id);
    for (const options of [{ token: payToken }, { headers: { cookie: `__Host-duebird_session=${payToken}` } }]) {
      assert.equal((await world.call(method.toUpperCase(), url, options)).status, 401, `${method} ${path}`);
    }
  }
});

test("links stop working once the invoice is paid or void", async () => {
  const { id, payToken } = await issued();
  for (const [status, expected] of [["partially_paid", 200], ["paid", 404], ["void", 404], ["draft", 404], ["sent", 200]]) {
    await world.issue(id, status);
    assert.equal((await view(payToken)).status, expected, status);
    if (expected === 404) assert.equal((await checkout(payToken)).status, 404, status);
  }
});

test("the amount and currency come from the stored invoice (SC-PAY-1.1)", async () => {
  const invoice = await issued();
  world.mock.requests.length = 0;
  for (const options of [{ body: { amount: 1, currency: "EGP" } }, { body: {} }]) assert.equal((await checkout(invoice.payToken, options)).status, 400);
  assert.equal((await world.call("POST", `/v1/pay/${invoice.payToken}/checkout?amount=1`)).status, 400);
  assert.deepEqual([world.mock.requests.length, (await row("checkout_sessions", invoice.id)).length], [0, 0]);
  await open(invoice);
  const [asked] = world.mock.requests;
  assert.deepEqual([asked.amount, asked.currency], [TOTAL, "USD"]);
  assert.ok(!JSON.stringify(asked).includes(invoice.payToken)); // the provider never sees the link
  // What is already paid is taken off.
  const partly = await issued();
  await world.db.inspect("UPDATE invoices SET amount_paid = 500, status = 'partially_paid' WHERE public_id = $1", [partly.id]);
  assert.equal((await open(partly)).amount, TOTAL - 500);
});

test("an invoice has one open checkout, however many tabs ask (SC-PAY-1.3)", async () => {
  const invoice = await issued();
  const answers = await Promise.all(Array.from({ length: 5 }, () => checkout(invoice.payToken)));
  assert.ok(answers.every(({ status }) => status === 200));
  assert.equal(new Set(answers.map(({ json }) => json.redirectUrl)).size, 1);
  assert.equal((await row("checkout_sessions", invoice.id)).length, 1);
  // The database holds the line by itself.
  await assert.rejects(world.db.inspect(`INSERT INTO checkout_sessions (organization_id, invoice_id, amount, currency)
    SELECT organization_id, id, 1, 'USD' FROM invoices WHERE public_id = $1`, [invoice.id]), /checkout_sessions_open_idx/);
  // Once it's over, a new one replaces it.
  await world.db.inspect("UPDATE checkout_sessions SET expires_at = now() - interval '1 minute'");
  const next = await open(invoice);
  assert.notEqual(next.id, answers[0].json.redirectUrl.split("/").at(-1));
  assert.deepEqual((await row("checkout_sessions", invoice.id)).map(({ status }) => status), ["expired", "open"]);
});

test("if the provider is down, nothing is lost and the next try finishes the same checkout", async () => {
  const invoice = await issued();
  const { server } = world.mock;
  const { port } = server.address();
  await new Promise((resolve) => { server.close(resolve); server.closeAllConnections(); });
  try {
    const res = await checkout(invoice.payToken);
    assert.deepEqual([res.status, res.json.code], [503, "unavailable"]);
  } finally {
    await new Promise((resolve) => { server.listen(port, "127.0.0.1", resolve); });
  }
  await open(invoice);
  assert.deepEqual((await row("checkout_sessions", invoice.id)).map(({ status }) => status), ["open"]);
  assert.deepEqual(await stateOf(invoice.id), ["sent", 0]);
});

test("voiding closes the checkout, here and at the provider; a payment that still comes is held (SC-PAY-1.3)", async () => {
  const [one, two] = [await issued(), await issued()];
  const [session, other] = [await open(one), await open(two)];
  assert.equal((await voidIt(one.id)).status, 200);
  const bulk = await world.call("POST", `/v1/orgs/${a.id}/invoices/bulk`, { token, body: { action: "void", invoiceIds: [two.id] } });
  assert.equal(bulk.json.results[0].outcome, "done");
  await world.until(() => session.status === "expired" && other.status === "expired", "the provider expires both");
  assert.equal((await row("checkout_sessions", one.id))[0].status, "closed");
  const event = eventFor(session);
  assert.equal((await world.event(event)).status, 204);
  assert.deepEqual(await stateOf(one.id), ["void", 0]);
  const [payment] = await row("payments", one.id);
  assert.deepEqual([payment.status, payment.held_reason, (await events(event.id))[0].held_reason], ["succeeded", "invoice_void", "invoice_void"]);
  assert.ok(world.logs.some(({ event: name, alert, eventId }) => name === "payment.event_held" && alert && eventId === event.id));
});

test("paying on the provider's page marks the invoice paid, and opening the success page doesn't", async () => {
  const invoice = await issued();
  const session = await open(invoice);
  const press = (button) => fetch(`http://127.0.0.1:${world.mock.server.address().port}/checkout/${session.id}/${button}`, { method: "POST", redirect: "manual" });
  await press("decline");
  await world.logged("payment.provider_event", ({ type }) => type === "payment.failed");
  assert.deepEqual([await stateOf(invoice.id), (await row("payments", invoice.id)).map(({ status }) => status)], [["sent", 0], ["failed"]]);
  const paid = await press("pay");
  assert.equal(paid.headers.get("location"), "https://pay.duebird.test/pay/done");
  for (let i = 0; i < 100 && (await stateOf(invoice.id))[0] !== "paid"; i += 1) await new Promise((resolve) => { setTimeout(resolve, 10); });
  assert.deepEqual(await stateOf(invoice.id), ["paid", TOTAL]);
  assert.equal((await voidIt(invoice.id)).status, 409);
});

test("a forged, changed, unsigned or old event is refused, stored nowhere, and raises an alert (SC-PAY-2.1)", async () => {
  const invoice = await issued();
  const session = await open(invoice);
  const event = eventFor(session);
  const now = Math.floor(Date.now() / 1000);
  const good = sign(JSON.stringify(event), world.secrets.webhookSecret);
  for (const [name, options, reason] of [
    ["wrong secret", { secret: "x".repeat(48) }, "wrong_signature"],
    ["changed body", { sent: { body: JSON.stringify(event).replace(String(TOTAL), "1") } }, "wrong_signature"],
    ["same JSON, other bytes", { sent: { body: JSON.stringify(event, null, 1) } }, "wrong_signature"],
    ["changed time", { sent: { signature: good.replace(/^t=\d+/, `t=${now - 1}`) } }, "wrong_signature"],
    ["empty signature", { sent: { signature: "" } }, "unsigned"],
    ["no time", { sent: { signature: good.split(",")[1] } }, "unsigned"],
    ["two signatures", { sent: { signature: `${good},v1=${"0".repeat(64)}` } }, "unsigned"],
    ["6 minutes old", { seconds: now - 360 }, "stale"],
    ["6 minutes ahead", { seconds: now + 360 }, "stale"],
  ]) {
    world.logs.length = 0;
    assert.equal((await world.event(event, options)).status, 401, name);
    assert.ok(world.logs.some((entry) => entry.event === "payment.event_refused" && entry.alert && entry.reason === reason), name);
  }
  assert.equal((await events(event.id)).length, 0);
  assert.deepEqual([await stateOf(invoice.id), (await row("payments", invoice.id)).length], [["sent", 0], 0]);
  for (const body of ["", "[]", "{", '{"id":"evt_x"}', JSON.stringify({ ...event, type: "payment.refunded" }), JSON.stringify({ ...event, id: 5 }), JSON.stringify({ ...event, id: "a b" })]) {
    assert.equal((await world.event(body)).status, 400, body);
  }
  assert.equal((await world.event(event, { seconds: now - 240 })).status, 204); // control: 4 minutes is fine
  assert.deepEqual(await stateOf(invoice.id), ["paid", TOTAL]);
});

test("an event counts once, also when both copies arrive together, and also under another event ID (SC-PAY-2.2)", async () => {
  const invoice = await issued();
  const event = eventFor(await open(invoice));
  const answers = await Promise.all([1, 2, 3].map(() => world.event(event)));
  assert.deepEqual(answers.map(({ status }) => status), [204, 204, 204]);
  assert.equal((await world.event({ ...event, id: "evt_again" })).status, 204);
  assert.deepEqual([await stateOf(invoice.id), (await row("payments", invoice.id)).length, (await events(event.id)).length], [["paid", TOTAL], 1, 1]);
});

test("an event that doesn't match its checkout is held, and blocks a second payment until someone looks (SC-PAY-2.2)", async () => {
  for (const [change, reason] of [
    [{ amount: 1 }, "amount_mismatch"], [{ amount: TOTAL + 1 }, "amount_mismatch"], [{ currency: "EGP" }, "currency_mismatch"],
    [{ amount: "2500" }, "unreadable"], [{ amount: 2500.5 }, "unreadable"], [{ paymentId: null }, "unreadable"],
  ]) {
    const invoice = await issued();
    const event = eventFor(await open(invoice), change);
    assert.equal((await world.event(event)).status, 204);
    assert.deepEqual([(await events(event.id))[0].held_reason, await stateOf(invoice.id), (await row("payments", invoice.id)).length], [reason, ["sent", 0], 0]);
    assert.equal((await checkout(invoice.payToken)).json.code, "payment_under_review");
    assert.equal((await voidIt(invoice.id)).status, 409);
  }
  const unknown = eventFor({ id: "cs_unknown", amount: 1, currency: "USD" });
  const refund = eventFor(await open(await issued()), { type: "refund.succeeded" });
  for (const [event, reason] of [[unknown, "unknown_session"], [refund, "refunds_not_supported"]]) {
    assert.equal((await world.event(event)).status, 204);
    assert.equal((await events(event.id))[0].held_reason, reason);
  }
});

test("a second payment for a paid invoice is recorded and held", async () => {
  const invoice = await issued();
  const session = await open(invoice);
  await world.event(eventFor(session));
  await world.event(eventFor(session));
  assert.deepEqual(await stateOf(invoice.id), ["paid", TOTAL]);
  assert.deepEqual((await row("payments", invoice.id)).map(({ held_reason: reason }) => reason), [null, "already_paid"]);
});

test("a payment of part of the total leaves the rest due", async () => {
  const invoice = await issued();
  const session = await open(invoice);
  await world.db.inspect("UPDATE checkout_sessions SET amount = 1000 WHERE provider_session_id = $1", [session.id]);
  await world.event(eventFor(session, { amount: 1000 }));
  assert.deepEqual(await stateOf(invoice.id), ["partially_paid", 1000]);
  assert.equal((await view(invoice.payToken)).json.amountDue, TOTAL - 1000);
});

test("the signed bytes are kept, and only the handler and reconciliation can read them (SC-PAY-2.3)", async () => {
  const body = `{ "id": "evt_bytes", "type":"payment.succeeded",  "created": 1, "data": {"note":"ق"} }`;
  assert.equal((await world.event(body)).status, 204);
  const [stored] = await events("evt_bytes");
  assert.equal(Buffer.from(stored.raw_body).toString(), body);
  assert.match(stored.signature, /^t=\d+,v1=/);
  const read = (role, text) => as(role, a, text);
  for (const role of ["duebird_payments", "duebird_recon"]) assert.ok((await read(role, "SELECT raw_body FROM provider_events")).length > 0, role);
  for (const role of ["duebird_api", "duebird_worker"]) await assert.rejects(read(role, "SELECT raw_body FROM provider_events"), /permission denied/, role);
  // Nobody can remove it for 13 months.
  assert.deepEqual(await read("duebird_recon", "DELETE FROM provider_events RETURNING id"), []);
  await world.db.inspect("UPDATE provider_events SET received_at = now() - interval '13 months 1 day' WHERE event_id = 'evt_bytes'");
  assert.equal((await read("duebird_recon", "DELETE FROM provider_events RETURNING id")).length, 1);
  await assert.rejects(read("duebird_payments", "DELETE FROM provider_events"), /permission denied/);
});

async function as(role, org, text) {
  const client = await world.db.poolFor(role).connect();
  try {
    await client.query("BEGIN");
    if (org) await client.query("SELECT set_config('app.current_org', (SELECT $1::text), true)", [String(org.internalId)]);
    return (await client.query(text, [])).rows;
  } finally {
    await client.query("ROLLBACK");
    client.release();
  }
}

test("each database role can do its own part and no more (T-MON-20)", async () => {
  for (const org of [a, b]) org.internalId = (await world.db.inspect("SELECT id FROM organizations WHERE public_id = $1", [org.id]))[0].id;
  await issued(b);
  await open(await issued(b));
  const invoice = await issued();
  const [{ id: mine }] = await world.db.inspect("SELECT id FROM invoices WHERE public_id = $1", [invoice.id]);
  // Control: this works, so the refusals below aren't about something else.
  assert.equal((await as("duebird_payments", a, `UPDATE invoices SET status = 'paid' WHERE id = ${mine} RETURNING id`)).length, 1);
  for (const [role, text] of [
    ["duebird_api", `UPDATE invoices SET status = 'paid' WHERE id = ${mine}`],
    ["duebird_api", `INSERT INTO invoices (organization_id, number, due_date, subtotal, tax, total, created_by, amount_paid) VALUES (${a.internalId}, 'x', now(), 0, 0, 0, 1, 5)`],
    ["duebird_api", "UPDATE checkout_sessions SET amount = 1"], ["duebird_api", "INSERT INTO pay_links (token_hash) VALUES ('x')"],
    ["duebird_api", "UPDATE invoice_sends SET status = 'sent'"], ["duebird_api", "SELECT * FROM reconciliation_runs"],
    ["duebird_worker", `UPDATE invoices SET status = 'paid' WHERE id = ${mine}`], ["duebird_worker", "UPDATE invoices SET amount_paid = 1"],
    ["duebird_worker", "SELECT * FROM payments"], ["duebird_worker", "SELECT * FROM checkout_sessions"], ["duebird_worker", "SELECT * FROM customers"],
    ["duebird_worker", "INSERT INTO invoice_sends (recipient) VALUES ('x')"], ["duebird_worker", "UPDATE invoice_sends SET recipient = 'x'"],
    ["duebird_payments", `UPDATE invoices SET status = 'void' WHERE id = ${mine}`], ["duebird_payments", "UPDATE invoices SET total = 1"],
    ["duebird_payments", "SELECT * FROM customers"], ["duebird_payments", "UPDATE payments SET amount = 1"], ["duebird_payments", "DELETE FROM payments"],
    ["duebird_recon", "UPDATE payments SET status = 'failed'"], ["duebird_recon", "SELECT * FROM invoices"], ["duebird_recon", "SELECT * FROM pay_links"],
    ["duebird_recon", "UPDATE reconciliation_runs SET finished_at = now()"],
  ]) await assert.rejects(as(role, a, text), /permission denied/, `${role}: ${text}`);

  // Row-level security on the new tables, with the filter forgotten.
  for (const [role, table] of [
    ["duebird_api", "invoice_sends"], ["duebird_api", "pay_links"], ["duebird_api", "checkout_sessions"], ["duebird_worker", "invoice_sends"],
    ["duebird_worker", "pay_links"], ["duebird_payments", "checkout_sessions"], ["duebird_payments", "payments"],
  ]) {
    const rows = await as(role, a, `SELECT organization_id FROM ${table}`);
    assert.ok(rows.length > 0 && rows.every(({ organization_id: id }) => String(id) === String(a.internalId)), `${role} ${table}`);
    await assert.rejects(as(role, null, `SELECT * FROM ${table}`), undefined, `${role} ${table} without an organization`);
  }
  assert.ok((await as("duebird_recon", null, "SELECT public_id FROM payments")).length > 0); // every organization's, on purpose
  assert.deepEqual(await world.db.inspect(
    "SELECT rolname FROM pg_roles WHERE rolname LIKE 'duebird%' AND (rolsuper OR rolbypassrls OR rolcreaterole)"), []);
});

test("the API's provider key can't read payments", async () => {
  const get = (key) => fetch(`http://127.0.0.1:${world.mock.server.address().port}/v1/payments`, { headers: { authorization: `Bearer ${key}` } });
  assert.deepEqual([(await get(world.secrets.checkoutKey)).status, (await get(world.secrets.secretKey)).status, (await get("x")).status], [403, 200, 401]);
});

test("an alert is raised when reconciliation hasn't finished for 26 hours, or nobody knows (SC-PAY-3.2)", async () => {
  const HOUR = 3_600_000;
  const at = async (hours, database = world.db.database) => {
    const alerts = [];
    await createReconciliationWatchdog({ database, now: () => Date.now() + hours * HOUR, log: (event, { alert }) => alerts.push([event, alert]) }).check();
    return alerts;
  };
  assert.deepEqual(await at(25), []); // it never ran, but the migration is fresh
  assert.deepEqual(await at(27), [["reconciliation.stale", true]]);
  await world.db.inspect("INSERT INTO reconciliation_runs (run_date, started_at, finished_at, compared) VALUES (now(), now(), now() + interval '10 hours', 0)");
  assert.deepEqual(await at(35), []);
  assert.deepEqual(await at(37), [["reconciliation.stale", true]]);
  assert.deepEqual(await at(0, { lastReconciliation: async () => { throw new Error("down"); } }), [["reconciliation.unknown", true]]);
});

test("no pay token, link or signature is ever logged (SC-X.9, SC-X.16)", async () => {
  const invoice = await issued();
  const event = eventFor(await open(invoice));
  await world.event(event);
  await view(`${invoice.payToken}x`);
  const text = JSON.stringify(world.logs);
  for (const secret of [invoice.payToken, invoice.reportToken, "/checkout/", "v1="]) assert.ok(!text.includes(secret), secret);
});

test("the API's provider key can't refund or see refunds, and the mock refunds once for each key", async () => {
  const session = await open(await issued());
  await fetch(`http://127.0.0.1:${world.mock.server.address().port}/checkout/${session.id}/pay`, { method: "POST", redirect: "manual" });
  const payment = world.mock.state.payments.find(({ sessionId }) => sessionId === session.id);
  const refund = async (key, amount, secret = world.secrets.secretKey) => (await fetch(`http://127.0.0.1:${world.mock.server.address().port}/v1/refunds`, {
    method: "POST", headers: { authorization: `Bearer ${secret}`, "idempotency-key": key },
    body: JSON.stringify({ reference: key, paymentId: payment.id, amount, currency: "USD" }) })).status;
  assert.equal(await refund("r1", 1000, world.secrets.checkoutKey), 403);
  assert.deepEqual([await refund("r1", 1000), await refund("r1", 1000), await refund("r1", 999), await refund("r2", 1501), await refund("r2", 1500)], [200, 200, 409, 422, 200]);
  assert.equal(payment.amountRefunded, TOTAL);
});
