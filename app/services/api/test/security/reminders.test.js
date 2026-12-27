// The reminder schedule, and sending one now. TC-REM-2.1 and 2.2, TC-X.10 and TC-X.14
// from the API's side (T-TEN-04, T-WRK-16, AB-44). Sending them is tested in
// services/worker/test.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { memoryStore, startWorld } from "../support/world.js";

const PHONE = "+201000000001";
let world, a, b, token;
before(async () => {
  world = await startWorld();
  ({ a, b } = await world.populate());
  token = await world.signIn(a.accountant);
  await settled(a);
  await settled(b);
});
after(() => world.close());

// Past the limit for new organizations, which has its own test.
const settled = async (org, on = world) => on.issue((await on.addInvoice(org)).id, "paid");
async function owed(contact = { email: "payer@x.test", phone: PHONE }, { org = a, on = world, status = "sent" } = {}) {
  const invoice = await on.addInvoice(org, { customerId: (await on.addCustomer(org, contact)).id });
  await on.issue(invoice.id, status);
  return invoice;
}
const remind = (id, body = { channels: ["email"] }, { org = a, as = token, on = world, headers } = {}) =>
  on.call("POST", `/v1/orgs/${org.id}/invoices/${id}/reminders`, { token: as, body, headers });
const messagesOf = async (id, on = world) => on.db.inspect(
  `SELECT m.* FROM reminder_messages m JOIN reminders r ON r.id = m.reminder_id JOIN invoices i ON i.id = r.invoice_id WHERE i.public_id = $1 ORDER BY m.id`, [id]);
const people = async (id) => (await messagesOf(id)).map(({ channel, recipient }) => `${channel} ${recipient}`).sort();
const finish = (on = world) => on.db.inspect("UPDATE reminder_messages SET status = 'sent' WHERE status = 'queued'");
// `count` text messages that the organization sent `ago`.
const texted = (org, count, ago = "1 hour", on = world, error = null) => on.db.inspect(
  `WITH r AS (INSERT INTO reminders (organization_id, invoice_id, requested_by)
     SELECT i.organization_id, i.id, i.created_by FROM invoices i JOIN organizations o ON o.id = i.organization_id WHERE o.public_id = $1 LIMIT 1 RETURNING *)
   INSERT INTO reminder_messages (organization_id, reminder_id, channel, recipient, status, requested_at, error)
     SELECT r.organization_id, r.id, 'sms', '+2010' || (10000000 + n), 'sent', now() - $3::interval, $4 FROM r, generate_series(1, $2::int) n`, [org.id, count, ago, error]);
const forget = (on = world) => on.db.inspect("DELETE FROM reminder_messages");

test("a reminder is recorded, one message for each channel, and each job holds only its row's ID", async () => {
  const { id } = await owed();
  world.jobs.length = 0;
  const res = await remind(id, { channels: ["email", "sms"] });
  assert.deepEqual([res.status, res.text], [202, ""]);
  const messages = await messagesOf(id);
  assert.deepEqual(messages.map(({ channel, recipient, status }) => [channel, recipient, status]), [["email", "payer@x.test", "queued"], ["sms", PHONE, "queued"]]);
  assert.deepEqual(world.jobs, messages.map(({ public_id: message }) => ({ name: "general.send_reminder", args: { message_id: message } })));
  assert.doesNotMatch(JSON.stringify(world.logs), /payer@x\.test|\+2010/);
});

test("at most 3 extra recipients, each on a channel that was asked for, and one message each (SC-REM-2.1)", async () => {
  const { id } = await owed();
  const four = ["1@x.test", "2@x.test", "3@x.test", "4@x.test"];
  for (const [what, body] of Object.entries({
    "four": { channels: ["email"], extraRecipients: four }, "four phones": { channels: ["sms"], extraRecipients: [1, 2, 3, 4].map((n) => `+20100000001${n}`) },
    "the same one twice": { channels: ["email"], extraRecipients: ["1@x.test", "1@x.test"] }, "a phone, by email": { channels: ["email"], extraRecipients: [PHONE] },
    "an email, by SMS": { channels: ["sms"], extraRecipients: ["1@x.test"] }, "neither": { channels: ["email", "sms"], extraRecipients: ["0100000000"] },
    "two in one": { channels: ["email"], extraRecipients: ["1@x.test,2@x.test"] }, "a hidden header": { channels: ["email"], extraRecipients: ["1@x.test\r\nBcc: 2@x.test"] },
    "no channel": { channels: [] }, "an unknown one": { channels: ["fax"] }, "a text of their own": { channels: ["email"], message: "Pay now" }, "nothing": {},
  })) assert.equal((await remind(id, body)).status, 400, what);
  assert.deepEqual(await messagesOf(id), []);

  assert.equal((await remind(id, { channels: ["email", "sms"], extraRecipients: ["Boss@x.test", "boss@x.test", "PAYER@x.test"] })).status, 202);
  assert.deepEqual(await people(id), ["email Boss@x.test", "email payer@x.test", `sms ${PHONE}`]);
  await finish();
  const other = await owed();
  assert.equal((await remind(other.id, { channels: ["email", "sms"], extraRecipients: ["1@x.test", "2@x.test", "+201000000009"] })).status, 202);
  assert.equal((await messagesOf(other.id)).length, 5);
});

test("only an invoice that was sent and is still owed, by someone with an address, can have one", async () => {
  for (const status of ["draft", "paid", "void"]) {
    const { id } = await owed(undefined, { status });
    assert.deepEqual([(await remind(id)).json.code, (await messagesOf(id)).length], ["nothing_to_remind", 0], status);
  }
  const credited = await owed();
  await world.db.inspect("UPDATE invoices SET amount_credited = total WHERE public_id = $1", [credited.id]);
  assert.equal((await remind(credited.id)).json.code, "nothing_to_remind");
  assert.equal((await remind((await owed(undefined, { status: "partially_paid" })).id)).status, 202);
  assert.equal((await remind((await owed({ phone: PHONE })).id)).json.code, "customer_without_email");
  assert.equal((await remind((await owed({ email: "p@x.test" })).id, { channels: ["email", "sms"] })).json.code, "customer_without_phone");
});

test("a second request while the first is on its way sends nothing", async () => {
  const { id } = await owed();
  assert.deepEqual((await Promise.all([remind(id), remind(id), remind(id)])).map(({ status }) => status).sort(), [202, 409, 409]);
  assert.equal((await messagesOf(id)).length, 1);
  await finish();
  assert.equal((await remind(id)).status, 202);
});

test("another organization's invoice can't be reminded of", async () => {
  const { id } = await owed(undefined, { org: b });
  assert.equal((await remind(id)).status, 404);
  assert.deepEqual(await messagesOf(id), []);
});

test("200 text messages a day for the organization, whoever asks and from wherever; email still works (SC-REM-2.2)", async () => {
  const proxied = await startWorld({ rateLimitStore: memoryStore(), trustedProxies: ["127.0.0.1"] });
  try {
    const orgs = await proxied.populate();
    await settled(orgs.a, proxied);
    await settled(orgs.b, proxied);
    await texted(orgs.a, 194, "23 hours", proxied);
    await texted(orgs.a, 50, "25 hours", proxied); // yesterday's
    await texted(orgs.a, 9, "1 hour", proxied, "sms_limit"); // stopped by the limit, so never sent
    const tokens = [await proxied.signIn(orgs.a.owner), await proxied.signIn(orgs.a.accountant), await proxied.signIn("mona@books.test")];
    const invoices = [];
    for (let i = 0; i < 20; i += 1) invoices.push(await owed(undefined, { org: orgs.a, on: proxied }));
    // 20 at once, with a new forwarding header each time: exactly 6 are left.
    const answers = await Promise.all(invoices.map(({ id }, i) => remind(id, { channels: ["sms"] }, {
      org: orgs.a, on: proxied, as: tokens[i % 3], headers: { "x-forwarded-for": `198.51.100.${i}`, "x-real-ip": `203.0.113.${i}`, forwarded: `for=192.0.2.${i}` } })));
    assert.deepEqual([202, 409].map((status) => answers.filter((answer) => answer.status === status).length), [6, 14]);
    assert.equal(answers.find(({ status }) => status === 409).json.code, "sms_limit");
    assert.equal(Number((await proxied.db.inspect("SELECT count(*) AS n FROM reminder_messages WHERE channel = 'sms' AND error IS NULL AND requested_at > now() - interval '24 hours'"))[0].n), 200);
    assert.ok(proxied.logs.some(({ event, reason, alert, count, organizationId }) => event === "reminder.refused" && reason === "sms_limit" && alert && count === 200 && organizationId === orgs.a.id));
    const { id } = invoices[answers.findIndex(({ status }) => status === 409)];
    assert.equal((await remind(id, { channels: ["email", "sms"] }, { org: orgs.a, on: proxied, as: tokens[0] })).status, 409);
    assert.deepEqual(await messagesOf(id, proxied), []); // both or neither
    assert.equal((await remind(id, { channels: ["email"] }, { org: orgs.a, on: proxied, as: tokens[0] })).status, 202);
    // Another organization has its own, also for the same person.
    const elsewhere = await owed(undefined, { org: orgs.b, on: proxied });
    assert.equal((await remind(elsewhere.id, { channels: ["sms"] }, { org: orgs.b, on: proxied, as: tokens[2] })).status, 202);
  } finally {
    await proxied.close();
  }
});

test("a request that doesn't fit in what is left sends none, and support hears at 80%", async () => {
  await forget();
  await texted(a, 158);
  const one = await owed();
  assert.equal((await remind(one.id, { channels: ["sms"], extraRecipients: ["+201000000011", "+201000000012"] })).status, 202); // 161
  assert.deepEqual(world.logs.filter(({ event }) => event === "reminder.sms_budget").map(({ alert, count }) => [alert, count]), [[true, 161]]);
  await texted(a, 37); // 198
  const two = await owed();
  assert.equal((await remind(two.id, { channels: ["sms"], extraRecipients: ["+201000000011", "+201000000012"] })).status, 409);
  assert.equal((await remind(two.id, { channels: ["sms"], extraRecipients: ["+201000000011"] })).status, 202);
  assert.equal(world.logs.filter(({ event }) => event === "reminder.sms_budget").length, 1);
  await forget();
});

test("manual reminders are limited to 300 an hour for the organization, not for a person or an address", async () => {
  const limited = await startWorld({ rateLimitStore: memoryStore(), trustedProxies: ["127.0.0.1"] });
  try {
    const { a: org, b: other } = await limited.populate();
    const nobody = "00000000-0000-4000-8000-000000000000";
    const tokens = [await limited.signIn(org.owner), await limited.signIn(org.accountant)];
    const from = (i, as = tokens[i % 2], where = org) => remind(nobody, undefined, { org: where, on: limited, as, headers: { "x-forwarded-for": `198.51.${i >> 8}.${i & 255}` } });
    for (let i = 0; i < 300; i += 50) for (const { status } of await Promise.all(Array.from({ length: 50 }, (_, n) => from(i + n)))) assert.equal(status, 404);
    assert.equal((await from(301)).status, 429);
    assert.equal((await from(302, await limited.signIn("mona@books.test"))).status, 429); // a third person
    assert.equal((await from(303, await limited.signIn(other.owner), other)).status, 404);
  } finally {
    await limited.close();
  }
});

test("a new organization's reminders count towards the 20 addresses it may write to in a day (SC-INV-2.2, RA-006)", async () => {
  const fresh = await startWorld();
  try {
    const { a: org } = await fresh.populate();
    const as = await fresh.signIn(org.owner);
    const send = async (n, extra = 3) => {
      const { id } = await owed({ email: `c${n}@x.test` }, { org, on: fresh });
      return (await remind(id, { channels: ["email"], extraRecipients: Array.from({ length: extra }, (_, i) => `e${n}-${i}@x.test`) }, { org, on: fresh, as })).status;
    };
    for (let n = 0; n < 4; n += 1) assert.equal(await send(n), 202); // 16
    assert.equal(await send(4, 2), 202); // 19
    assert.equal(await send(5, 1), 429);
    assert.equal(await send(6, 0), 202); // 20
    // The invoice itself counts in the same way.
    const invoice = await fresh.addInvoice(org, { customerId: (await fresh.addCustomer(org, { email: "new@x.test" })).id });
    const post = () => fresh.call("POST", `/v1/orgs/${org.id}/invoices/${invoice.id}/send`, { token: as });
    assert.equal((await post()).json.code, "recipient_limit");
    await settled(org, fresh);
    assert.equal((await post()).status, 202);
  } finally {
    await fresh.close();
  }
});

test("if the queue is down, the messages are kept for the worker's sweep", async () => {
  const { id } = await owed();
  world.state.jobsFail = true;
  try {
    assert.equal((await remind(id)).status, 202);
  } finally {
    world.state.jobsFail = false;
  }
  assert.equal((await messagesOf(id))[0].status, "queued");
});

test("deleting the customer deletes the addresses of everyone who was reminded (SC-CUS-1.2)", async () => {
  const invoice = await owed();
  const kept = await owed();
  for (const { id } of [invoice, kept]) assert.equal((await remind(id, { channels: ["email", "sms"], extraRecipients: ["boss@x.test"] })).status, 202);
  assert.equal((await world.call("DELETE", `/v1/orgs/${a.id}/customers/${invoice.customerId}`, { token: await world.signIn(a.owner) })).status, 204);
  assert.deepEqual((await messagesOf(invoice.id)).map(({ recipient }) => recipient), [null, null, null]);
  assert.equal((await people(kept.id)).length, 3);
});

// --- The schedule ---

const settings = (body, { org = a, as = token } = {}) => world.call(body ? "PUT" : "GET", `/v1/orgs/${org.id}/reminder-settings`, { token: as, body });

test("the schedule is off at first, is replaced as a whole, and belongs to one organization", async () => {
  assert.deepEqual((await settings()).json, { enabled: false, daysAfterDue: [], channels: [] });
  const saved = { enabled: true, daysAfterDue: [3, 7, 30], channels: ["email", "sms"] };
  assert.deepEqual((await settings({ ...saved, daysAfterDue: [30, 3, 7, 3] })).json, saved);
  assert.deepEqual((await settings()).json, saved);
  assert.deepEqual((await settings(undefined, { org: b, as: await world.signIn(b.viewer) })).json.enabled, false);
  assert.ok(world.logs.some(({ event, actor, organizationId }) => event === "reminders.settings_changed" && actor && organizationId === a.id));
  assert.deepEqual((await settings({ enabled: false })).json, { enabled: false, daysAfterDue: [], channels: [] });
});

test("a schedule outside the contract, or one that would do nothing, is refused", async () => {
  await settings({ enabled: true, daysAfterDue: [3], channels: ["email"] });
  for (const body of [{ enabled: "yes" }, { daysAfterDue: [0] }, { daysAfterDue: [91] }, { daysAfterDue: [1.5] }, { daysAfterDue: [1, 2, 3, 4, 5, 6] }, { channels: ["fax"] }, { organizationId: b.id },
    { enabled: true }, { enabled: true, daysAfterDue: [3] }, { enabled: true, channels: ["email"] }]) assert.equal((await settings(body)).status, 400, JSON.stringify(body));
  assert.deepEqual((await settings()).json.daysAfterDue, [3]);
});

test("neither role can make up a reminder that nobody asked for (SC-X.14)", async () => {
  const [{ id: org }] = await world.db.inspect("SELECT id FROM organizations WHERE public_id = $1", [a.id]);
  for (const [role, text] of [
    ["duebird_worker", "INSERT INTO reminders (organization_id, invoice_id, requested_by) VALUES (1, 1, 1)"], ["duebird_worker", "INSERT INTO reminder_messages (channel) VALUES ('sms')"],
    ["duebird_worker", "UPDATE reminder_messages SET recipient = 'x'"], ["duebird_worker", "SELECT email FROM customers"], ["duebird_worker", "SELECT phone FROM customers"],
    ["duebird_worker", "INSERT INTO webhook_deliveries (event_type) VALUES ('invoice.paid')"], ["duebird_worker", "UPDATE webhook_deliveries SET data = '{}'"], ["duebird_worker", "UPDATE webhook_endpoints SET url = 'https://x'"],
    ["duebird_worker", "SELECT * FROM attachments"], ["duebird_api", "INSERT INTO reminders (organization_id, invoice_id, days_after_due) VALUES (1, 1, 3)"],
    ["duebird_api", "UPDATE reminder_messages SET status = 'cancelled'"], ["duebird_api", "UPDATE reminder_messages SET requested_at = now() - interval '2 days'"], ["duebird_api", "DELETE FROM reminder_messages"],
    ["duebird_api", "SELECT * FROM plan_reminder(gen_random_uuid())"], ["duebird_api", "SELECT add_webhook_deliveries(1, 'invoice.paid', '{}')"], ["duebird_worker", "SELECT add_webhook_deliveries(1, 'invoice.paid', '{}')"],
    ...["duebird_payments", "duebird_recon"].flatMap((name) => ["attachments", "webhook_endpoints", "webhook_deliveries", "reminder_settings", "reminders", "reminder_messages"].map((table) => [name, `SELECT * FROM ${table}`])),
  ]) {
    const client = await world.db.poolFor(role).connect();
    try {
      await client.query("BEGIN");
      await client.query("SELECT set_config('app.current_org', $1, true)", [String(org)]);
      await assert.rejects(client.query(text, []), /permission denied/, `${role}: ${text}`);
    } finally {
      await client.query("ROLLBACK");
      client.release();
    }
  }
});
