// Asking for an invoice to be sent. TC-INV-2.2 (the limit and the report), TC-X.10
// and TC-X.14 from the API's side (T-WRK-03, T-WRK-05, T-WRK-15). The worker's
// side is in services/worker/test.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { buildMessage } from "../../src/jobs/publisher.js";
import { startWorld } from "../support/world.js";

let world, a, b, token;
before(async () => {
  world = await startWorld();
  ({ a, b } = await world.populate());
  token = await world.signIn(a.accountant);
});
after(() => world.close());

const invoiceFor = async (email, org = a) => world.addInvoice(org, { customerId: (await world.addCustomer(org, email ? { email } : {})).id });
const send = (id, org = a, session = token) => world.call("POST", `/v1/orgs/${org.id}/invoices/${id}/send`, { token: session });
const sendsOf = (id) => world.db.inspect(
  "SELECT s.* FROM invoice_sends s JOIN invoices i ON i.id = s.invoice_id WHERE i.public_id = $1 ORDER BY s.id", [id]);
const finish = (id, status, uncertain = false) => world.db.inspect(
  "UPDATE invoice_sends SET status = $2, uncertain = $3 WHERE invoice_id = (SELECT id FROM invoices WHERE public_id = $1)", [id, status, uncertain]);

test("a send is recorded, and the job holds the row's ID and nothing else", async () => {
  const { id } = await invoiceFor("payer@x.test");
  world.jobs.length = 0;
  const res = await send(id);
  assert.deepEqual([res.status, res.json.id, res.json.status], [202, id, "draft"]);
  const [row, ...others] = await sendsOf(id);
  assert.equal(others.length, 0);
  assert.deepEqual([row.status, row.recipient], ["queued", "payer@x.test"]);
  assert.deepEqual(world.jobs, [{ name: "general.send_invoice", args: { send_id: row.public_id } }]);
  assert.ok(!JSON.stringify(world.logs).includes("payer@x.test"));
});

test("until it has gone out, an invoice can't be sent again or changed", async () => {
  const invoice = await invoiceFor("payer@x.test");
  const change = () => world.call("PATCH", `/v1/orgs/${a.id}/invoices/${invoice.id}`, { token, body: {
    customerId: invoice.customerId, dueDate: invoice.dueDate, lineItems: [{ description: "x", quantity: 1, unitAmount: 1 }] } });
  await send(invoice.id);
  for (const status of ["queued", "sending"]) {
    await finish(invoice.id, status);
    for (const res of [await send(invoice.id), await change()]) assert.deepEqual([res.status, res.json.code], [409, "invoice_being_sent"], status);
  }
  assert.equal((await sendsOf(invoice.id)).length, 1);
  await finish(invoice.id, "failed");
  assert.equal((await change()).status, 200);
  assert.equal((await send(invoice.id)).status, 202);
});

test("two requests at once record one send", async () => {
  const { id } = await invoiceFor("payer@x.test");
  assert.deepEqual((await Promise.all([send(id), send(id)])).map(({ status }) => status).sort(), [202, 409]);
  assert.equal((await sendsOf(id)).length, 1);
});

test("only a draft with an address can be sent, or one whose email may be lost", async () => {
  assert.equal((await send((await invoiceFor(null)).id)).json.code, "customer_without_email");
  const { id } = await invoiceFor("payer@x.test");
  await send(id);
  await finish(id, "sent");
  for (const status of ["sent", "partially_paid", "paid", "void"]) {
    await world.issue(id, status);
    assert.deepEqual([(await send(id)).json.code], ["invoice_not_sendable"], status);
  }
  await world.issue(id, "sent");
  await finish(id, "sent", true);
  assert.equal((await send(id)).status, 202);
});

test("if the queue is down, the send is kept for the worker's sweep", async () => {
  const { id } = await invoiceFor("payer@x.test");
  world.state.jobsFail = true;
  try {
    assert.equal((await send(id)).status, 202);
  } finally {
    world.state.jobsFail = false;
  }
  assert.equal((await sendsOf(id))[0].status, "queued");
  assert.ok(world.logs.some(({ event, target }) => event === "jobs.publish_failed" && target === id));
});

test("deleting the customer deletes the address, and waits for an email that is going out", async () => {
  const owner = await world.signIn(a.owner);
  const invoice = await invoiceFor("gone@x.test");
  const remove = () => world.call("DELETE", `/v1/orgs/${a.id}/customers/${invoice.customerId}`, { token: owner });
  await send(invoice.id);
  await finish(invoice.id, "sending");
  assert.deepEqual([(await remove()).json.code, (await sendsOf(invoice.id))[0].recipient], ["invoice_being_sent", "gone@x.test"]);
  await finish(invoice.id, "queued");
  assert.equal((await remove()).status, 204);
  assert.equal((await sendsOf(invoice.id))[0].recipient, null);
});

test("a new organization emails 20 different people a day, until an invoice is paid (SC-INV-2.2)", async () => {
  const session = await world.signIn(b.owner);
  const sendTo = async (email) => {
    const invoice = await invoiceFor(email, b);
    return { invoice, res: await send(invoice.id, b, session) };
  };
  const first = await Promise.all(Array.from({ length: 19 }, (_, i) => sendTo(`p${i}@x.test`)));
  assert.ok(first.every(({ res }) => res.status === 202));
  // Two more at the same moment: only one is the 20th.
  const race = await Promise.all([sendTo("p19@x.test"), sendTo("p20@x.test")]);
  assert.deepEqual(race.map(({ res }) => res.status).sort(), [202, 429]);
  const refused = await sendTo("p21@x.test");
  assert.deepEqual([refused.res.status, refused.res.json.code, (await sendsOf(refused.invoice.id)).length], [429, "recipient_limit", 0]);
  assert.ok(world.logs.some(({ event, count, organizationId }) => event === "invoice.recipient_limit" && count === 21 && organizationId === b.id));
  assert.equal((await sendTo("P3@X.test")).res.status, 202); // someone they already wrote to
  // Deleting a customer doesn't make room.
  assert.equal((await world.call("DELETE", `/v1/orgs/${b.id}/customers/${first[0].invoice.customerId}`, { token: session })).status, 204);
  assert.equal((await sendTo("p22@x.test")).res.status, 429);
  // Another organization has its own count.
  assert.equal((await send((await invoiceFor("p99@x.test")).id)).status, 202);
  await world.db.inspect("UPDATE invoice_sends SET requested_at = requested_at - interval '25 hours'");
  assert.equal((await sendTo("p23@x.test")).res.status, 202);
  await world.db.inspect("UPDATE invoice_sends SET requested_at = now()");
  assert.equal((await sendTo("p24@x.test")).res.status, 429);
  await world.issue(first[1].invoice.id, "paid");
  assert.equal((await sendTo("p24@x.test")).res.status, 202);
});

test("the report link records one report for each message, and needs no account", async () => {
  const { id } = await world.addInvoice(a);
  const { payToken, reportToken } = await world.deliver(id);
  const report = (body) => world.call("POST", "/v1/abuse-reports", { body });
  for (let i = 0; i < 2; i += 1) assert.deepEqual([(await report({ reportToken, reason: "fake" })).status], [202]);
  assert.deepEqual((await world.db.inspect("SELECT reason FROM abuse_reports")).map(({ reason }) => reason), ["fake"]);
  assert.ok(world.logs.some(({ event, alert, organizationId }) => event === "abuse.reported" && alert && organizationId === a.id));
  // Neither token does the other's work.
  assert.equal((await report({ reportToken: payToken, reason: "fake" })).status, 404);
  assert.equal((await world.call("GET", `/v1/pay/${reportToken}`)).status, 404);
  assert.equal((await report({ reportToken, reason: "fake", email: "x@x.test" })).status, 400);
});

test("a job can't be published with anything but its IDs (SC-X.10)", () => {
  const id = "0f8fad5b-d9cb-469f-a165-70867728950e";
  assert.equal(buildMessage("general.send_invoice", { send_id: id }).queue, "general");
  for (const [name, args] of [
    ["general.send_invoice", {}], ["general.send_invoice", { send_id: 1 }], ["general.send_invoice", { send_id: "payer@x.test" }],
    ["general.send_invoice", { send_id: id, token: id }], ["general.send_invoice", { sendId: id }], ["money.reconcile", {}], ["constructor", {}],
  ]) assert.throws(() => buildMessage(name, args), TypeError, `${name} ${JSON.stringify(args)}`);
});

// The worker's tests run this file's message through Celery.
test("a message looks like the one the worker is tested with", async () => {
  const golden = JSON.parse(await readFile(new URL("../../../worker/test/published-job.json", import.meta.url), "utf8"));
  const { message } = buildMessage("general.send_invoice", { send_id: "0f8fad5b-d9cb-469f-a165-70867728950e" });
  const id = golden.headers.id;
  Object.assign(message.headers, { id, root_id: id });
  Object.assign(message.properties, { correlation_id: id, delivery_tag: golden.properties.delivery_tag });
  assert.deepEqual(message, golden);
});
