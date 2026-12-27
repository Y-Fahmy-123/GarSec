// Registering webhook endpoints, and the events they get. TC-WHK-1.1 and 1.2 from the
// API's side (T-WRK-17, T-WRK-18, AB-42). Delivery is tested in services/worker/test.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createPublicClient } from "../../src/http/safe-client.js";
import { signingSecret } from "../../src/webhooks/signing.js";
import { startWorld } from "../support/world.js";

const ALL = ["invoice.sent", "invoice.paid", "invoice.voided", "payment.refunded", "credit_note.issued"];
// What DNS says in these tests.
const names = { "hooks.example": ["1.1.1.1"], "inside.example": ["10.0.0.5"], "both.example": ["1.1.1.1", "127.0.0.1"], "metadata.example": ["169.254.169.254"], "six.example": ["fd00::1"] };
const lookup = (name, _options, callback) => (names[name]
  ? callback(null, names[name].map((address) => ({ address, family: address.includes(":") ? 6 : 4 }))) : callback(Object.assign(new Error("no"), { code: "ENOTFOUND" })));

let world, a, b, owner;
before(async () => {
  world = await startWorld({ publicHttp: createPublicClient({ lookup }) });
  ({ a, b } = await world.populate());
  owner = await world.signIn(a.owner);
});
after(() => world.close());

const path = (org = a) => `/v1/orgs/${org.id}/webhook-endpoints`;
const create = (fields = {}, { org = a, token = owner } = {}) => world.call("POST", path(org), { token, body: { url: "https://hooks.example/in", events: ALL, ...fields } });
const list = async (org = a, token = owner) => (await world.call("GET", path(org), { token })).json;
const remove = (id, { org = a, token = owner } = {}) => world.call("DELETE", `${path(org)}/${id}`, { token });
const clear = () => world.db.inspect("UPDATE webhook_endpoints SET status = 'deleted'");
const events = async () => (await world.db.inspect(`SELECT d.*, e.public_id AS endpoint FROM webhook_deliveries d JOIN webhook_endpoints e ON e.id = d.endpoint_id ORDER BY d.id`));

test("the secret is shown once, belongs to one endpoint, and isn't in the database (SC-WHK-1.2)", async () => {
  await clear();
  const [one, two] = [await create(), await create()];
  assert.equal(one.status, 201);
  assert.match(one.json.signingSecret, /^whsec_[\w-]{43}$/);
  assert.notEqual(one.json.signingSecret, two.json.signingSecret);
  const listed = await list();
  assert.deepEqual(listed.map(({ id, url, events: wanted, status }) => [id, url, wanted, status]),
    [one, two].map(({ json }) => [json.id, "https://hooks.example/in", ALL, "active"]));
  const rows = await world.db.inspect("SELECT * FROM webhook_endpoints");
  for (const { json: { signingSecret: secret } } of [one, two]) assert.ok(!JSON.stringify([listed, rows, world.logs]).includes(secret.slice(6)));
  // Another service key would make another secret out of the same row.
  const [{ secret_salt: salt }] = await world.db.inspect("SELECT secret_salt FROM webhook_endpoints WHERE public_id = $1", [one.json.id]);
  assert.equal(signingSecret(world.secrets.webhookSigningKey, salt), one.json.signingSecret);
  assert.notEqual(signingSecret("x".repeat(48), salt), one.json.signingSecret);
});

test("the API's role can't read what the secret is made from", async () => {
  const client = await world.db.pool.connect();
  try {
    for (const text of ["SELECT secret_salt FROM webhook_endpoints", "SELECT * FROM webhook_endpoints", "SELECT * FROM webhook_deliveries", "INSERT INTO webhook_deliveries (event_type) VALUES ('x')",
      "UPDATE webhook_endpoints SET url = 'https://x'"]) {
      await client.query("BEGIN");
      await client.query("SELECT set_config('app.current_org', '1', true)", []);
      await assert.rejects(client.query(text, []), /permission denied/, text);
      await client.query("ROLLBACK");
    }
  } finally {
    client.release();
  }
});

// The same input as in the worker's test_webhooks.py, and the same secret.
test("the worker makes the same secret", () => {
  assert.equal(signingSecret("k".repeat(32), Buffer.alloc(32, 7)), SAME);
});
const SAME = "whsec_yvrD2XunbL6MlsWkmsoOLKTklI3H1VHTxboNDcWXvdU";

test("an address inside, or not HTTPS on port 443, is refused with one answer (SC-WHK-1.1, AB-42)", async () => {
  await clear();
  const answers = new Set();
  for (const url of [
    "https://127.0.0.1/", "https://10.0.0.5/", "https://169.254.169.254/latest/meta-data", "https://[::1]/", "https://[::ffff:10.0.0.5]/", "https://2130706433/", "https://0x7f.1/",
    "https://inside.example/", "https://both.example/", "https://metadata.example/", "https://six.example/", "https://nowhere.example/", "https://localhost/", "https://postgres:5432/",
    "https://hooks.example:8443/", "https://user:pw@hooks.example/", "https://hooks.example@inside.example/",
  ]) {
    const { status, json } = await create({ url });
    assert.equal(status, 400, url);
    answers.add(`${json.code} ${json.message}`);
  }
  assert.equal(answers.size, 1);
  for (const url of ["http://hooks.example/", "ftp://hooks.example/", "file:///etc/passwd", "//hooks.example/", "HTTPS:hooks", "", 5, `https://hooks.example/${"x".repeat(2000)}`]) assert.equal((await create({ url })).status, 400, String(url));
  assert.deepEqual(await list(), []);
  assert.equal((await create({ url: "https://HOOKS.example/a/../in?key=1#part" })).json.url, "https://hooks.example/in?key=1");
});

test("events come from the contract's list", async () => {
  for (const wanted of [[], ["invoice.created"], ["*"], ["invoice.paid", "invoice.paid"], "invoice.paid", undefined]) assert.equal((await create({ events: wanted })).status, 400, JSON.stringify(wanted));
  assert.equal((await create({ status: "paused" })).status, 400);
});

test("an organization has 10 endpoints at most, also when it asks for many at once", async () => {
  await clear();
  const answers = await Promise.all(Array.from({ length: 13 }, () => create()));
  assert.deepEqual([201, 409].map((status) => answers.filter((answer) => answer.status === status).length), [10, 3]);
  assert.equal((await remove(answers.find(({ status }) => status === 201).json.id)).status, 204);
  assert.equal((await create()).status, 201);
});

test("nobody reaches another organization's endpoints", async () => {
  await clear();
  const token = await world.signIn(b.owner);
  const { json: { id } } = await create({}, { org: b, token });
  assert.deepEqual(await list(), []);
  assert.equal((await remove(id)).status, 404);
  assert.equal((await list(b, token)).length, 1);
  assert.deepEqual([(await remove(id, { org: b, token })).status, (await remove(id, { org: b, token })).status, await list(b, token)], [204, 404, []]);
});

test("each change is one event for each endpoint that wants it, in its own organization, with IDs and amounts only", async () => {
  await clear();
  const all = (await create()).json.id;
  const paid = (await create({ events: ["invoice.paid"] })).json.id;
  await create({}, { org: b, token: await world.signIn(b.owner) });
  const gone = (await create()).json.id;
  await remove(gone);
  const paused = (await create()).json.id;
  await world.db.inspect("UPDATE webhook_endpoints SET status = 'paused' WHERE public_id = $1", [paused]);
  await world.db.inspect("DELETE FROM webhook_deliveries");

  const customer = await world.addCustomer(a, { name: "Secret Customer", email: "payer@secret.test", phone: "+201000000000", taxId: "EG-SECRET" });
  const invoice = await world.addInvoice(a, { customerId: customer.id, notes: "secret note" });
  const accountant = await world.signIn(a.accountant, { mfaAge: 5 });
  const { payToken } = await world.deliver(invoice.id);
  // Paid through the real path: the provider's signed event.
  const session = (await world.call("POST", `/v1/pay/${payToken}/checkout`)).json.redirectUrl.split("/").at(-1);
  const event = { id: "evt_whk", type: "payment.succeeded", created: 1, data: { paymentId: "pay_whk", checkoutSessionId: session, amount: 2500, currency: "USD" } };
  for (let i = 0; i < 2; i += 1) assert.equal((await world.event(event)).status, 204); // a repeat is no second event
  const note = await world.call("POST", `/v1/orgs/${a.id}/invoices/${invoice.id}/credit-notes`, { token: accountant, body: { amount: 100, reason: "secret reason" }, headers: { "idempotency-key": randomUUID() } });
  assert.equal(note.status, 201);
  const [{ public_id: paymentId }] = await world.db.inspect("SELECT public_id FROM payments WHERE provider_payment_id = 'pay_whk'");
  const refund = await world.call("POST", `/v1/orgs/${a.id}/payments/${paymentId}/refunds`, { token: accountant, body: { amount: 700, reason: "secret reason" }, headers: { "idempotency-key": randomUUID() } });
  assert.equal(refund.status, 201);
  assert.equal((await events()).filter(({ event_type: type }) => type === "payment.refunded").length, 0); // asked for, not done
  const recon = await world.db.poolFor("duebird_recon").connect();
  await recon.query("BEGIN");
  await recon.query("SELECT set_config('app.current_org', (SELECT '1'), true)");
  await recon.query("SELECT settle_refund($1, 'succeeded', 're_whk')", [refund.json.id]);
  await recon.query("COMMIT");
  recon.release();
  const voided = await world.addInvoice(a);
  await world.call("POST", `/v1/orgs/${a.id}/invoices/${voided.id}/void`, { token: accountant });

  const [amounts, sent] = [{ currency: "USD", total: 2500, amountCredited: 0 }, await events()];
  assert.deepEqual(sent.filter(({ endpoint }) => endpoint === all).map(({ event_type: type, data }) => [type, data]), [
    ["invoice.sent", { ...amounts, invoiceId: invoice.id, number: invoice.number, status: "sent", amountPaid: 0 }],
    ["invoice.paid", { ...amounts, invoiceId: invoice.id, number: invoice.number, status: "paid", amountPaid: 2500 }],
    ["credit_note.issued", { creditNoteId: note.json.id, invoiceId: invoice.id, currency: "USD", amount: 100 }],
    ["payment.refunded", { refundId: refund.json.id, paymentId, invoiceId: invoice.id, currency: "USD", amount: 700 }],
    ["invoice.voided", { ...amounts, invoiceId: voided.id, number: voided.number, status: "void", amountPaid: 0 }],
  ]);
  assert.deepEqual(sent.filter(({ endpoint }) => endpoint === paid).map(({ event_type: type }) => type), ["invoice.paid"]);
  assert.equal(sent.length, 6); // nobody else got any
  assert.doesNotMatch(JSON.stringify(sent), /secret/i);
  assert.equal(new Set(sent.map(({ public_id: id }) => id)).size, 6);
});

test("a change that is undone makes no event", async () => {
  const before = (await events()).length;
  const { id } = await world.addInvoice(a);
  await world.issue(id, "paid");
  const after = (await events()).length;
  assert.ok(after > before); // control
  assert.equal((await world.call("POST", `/v1/orgs/${a.id}/invoices/${id}/void`, { token: owner })).status, 409);
  assert.equal((await events()).length, after);
});

test("no URL is logged, because it can hold a secret", async () => {
  await clear();
  await create({ url: "https://hooks.example/token-in-the-path" });
  assert.ok(world.logs.some(({ event, actor, target }) => event === "webhook.endpoint_created" && actor && target));
  assert.doesNotMatch(JSON.stringify(world.logs), /hooks\.example|token-in/);
});
