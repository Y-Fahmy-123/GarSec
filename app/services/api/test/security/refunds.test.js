// Asking for a refund. TC-RFD-1.1 to 1.4 (T-MON-10, 12, 14, 29). The other half,
// where the money moves, is in services/worker/test/test_refunds.py, and so are the
// locks between real connections: PGlite has only one.
import { after, before, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { seconds } from "../support/keycloak.js";
import { startWorld } from "../support/world.js";

const PAID = 2500;
let world, a, b, token, apiToken;
before(async () => {
  world = await startWorld();
  ({ a, b } = await world.populate());
  token = await world.signIn(a.accountant, { mfaAge: 5 });
  apiToken = await world.tokenFor(await world.addKey(a, ["refunds:write"]));
  await world.mailTo(a.owner, "ownerNotice"); // about the key, so it doesn't arrive in the middle of a test
});
beforeEach(async () => {
  await world.db.inspect("DELETE FROM refunds");
  world.logs.length = world.mail.length = 0;
});
after(() => world.close());

const paid = async (org = a, amount = PAID, status = "succeeded") => {
  const { id } = await world.addInvoice(org);
  await world.issue(id, "paid");
  return (await world.pay(id, status, amount))[0].public_id;
};
const refund = (paymentId, amount, { as = token, org = a, key = randomUUID(), reason = "Damaged goods", headers = { "idempotency-key": key } } = {}) =>
  world.call("POST", `/v1/orgs/${org.id}/payments/${paymentId}/refunds`, { token: as, body: { amount, reason }, headers });
const stored = () => world.db.inspect("SELECT r.*, p.public_id AS payment FROM refunds r JOIN payments p ON p.id = r.payment_id ORDER BY r.id");
const sum = async () => (await stored()).reduce((total, { amount }) => total + Number(amount), 0);
const settle = (id, status) => world.db.inspect(
  "UPDATE refunds SET status = $2, finished_at = now(), provider_refund_id = 're_' || public_id WHERE public_id = $1", [id, status]);

test("a refund is recorded as pending, with who asked and why, and the API moves nothing", async () => {
  const paymentId = await paid();
  const [jobs, requests] = [world.jobs.length, world.mock.requests.length];
  const { status, json } = await refund(paymentId, 1000);
  assert.equal(status, 201);
  assert.deepEqual({ ...json, id: null, createdAt: null }, { id: null, paymentId, amount: 1000, status: "pending", createdAt: null });
  const [row] = await stored();
  assert.deepEqual([row.public_id, row.payment, Number(row.amount), row.status, row.reason, row.via_api_token, row.attempts],
    [json.id, paymentId, 1000, "pending", "Damaged goods", false, 0]);
  // worker-money finds the row itself: no request may start a money job (SC-X.18).
  assert.deepEqual([world.jobs.length, world.mock.requests.length], [jobs, requests]);
  assert.ok(world.logs.some(({ event, refundId, actor }) => event === "payment.refund_requested" && refundId === json.id && actor === a.members.accountant.user.id));
  assert.equal(world.mail.length, 0); // only refunds with a token are emailed
});

test("refunds never add up to more than was captured (SC-RFD-1.1)", async () => {
  const paymentId = await paid();
  const over = await refund(paymentId, PAID + 1);
  assert.deepEqual([over.status, over.json.code], [409, "refund_too_large"]);
  assert.equal((await refund(paymentId, 1000)).status, 201);
  assert.equal((await refund(paymentId, 1501)).status, 409);
  const { json: second } = await refund(paymentId, 1500);
  assert.equal((await refund(paymentId, 1)).status, 409);
  assert.equal(await sum(), PAID);
  // What the provider refused gave nothing back, so it can be asked for again.
  await settle(second.id, "failed");
  assert.equal((await refund(paymentId, 1501)).status, 409);
  assert.equal((await refund(paymentId, 1500)).status, 201);
});

test("20 refunds at once stop at the captured amount (AB-34)", async () => {
  const paymentId = await paid();
  const answers = await Promise.all(Array.from({ length: 20 }, () => refund(paymentId, 300)));
  assert.equal(answers.filter(({ status }) => status === 201).length, 8); // 2400 of 2500
  assert.equal(answers.filter(({ status }) => status === 409).length, 12);
  assert.equal(await sum(), 2400);
});

test("only a whole, positive amount and a reason are accepted", async () => {
  const paymentId = await paid();
  for (const amount of [0, -1, 1.5, "100", null, 100_000_000_001]) assert.equal((await refund(paymentId, amount)).status, 400, String(amount));
  for (const reason of ["", "ab", "x".repeat(501), "a\0bc", undefined]) {
    assert.equal((await world.call("POST", `/v1/orgs/${a.id}/payments/${paymentId}/refunds`, { token, body: { amount: 1, reason }, headers: { "idempotency-key": randomUUID() } })).status, 400);
  }
  assert.equal((await world.call("POST", `/v1/orgs/${a.id}/payments/${paymentId}/refunds`, {
    token, body: { amount: 1, reason: "Damaged", paymentId: "pay_other" }, headers: { "idempotency-key": randomUUID() } })).status, 400);
  assert.equal((await stored()).length, 0);
});

test("a payment that was never captured, or that the provider doesn't know, can't be refunded; one that is held can", async () => {
  for (const status of ["pending", "failed"]) assert.equal((await refund(await paid(a, PAID, status), 1)).json.code, "payment_not_refundable", status);
  const unknown = await paid();
  await world.db.inspect("UPDATE payments SET provider_payment_id = NULL WHERE public_id = $1", [unknown]);
  assert.equal((await refund(unknown, 1)).json.code, "payment_not_refundable");
  const held = await paid();
  await world.db.inspect("UPDATE payments SET held_reason = 'already_paid' WHERE public_id = $1", [held]);
  assert.equal((await refund(held, PAID)).status, 201);
});

test("another organization's payment is a 404, and nothing is recorded (SC-RFD-1.2, AB-35)", async () => {
  const foreign = await paid(b);
  const res = await refund(foreign, 1);
  const missing = await refund(randomUUID(), 1);
  assert.deepEqual([res.status, res.json.code, res.json.message], [404, missing.json.code, missing.json.message]);
  assert.equal((await stored()).length, 0);
  // Control: its own accountant can.
  assert.equal((await refund(foreign, 1, { as: await world.signIn(b.accountant, { mfaAge: 5 }), org: b })).status, 201);
});

test("from the web app it needs an MFA check in the last 10 minutes (SC-RFD-1.3)", async () => {
  const paymentId = await paid();
  for (const [name, as] of [["no MFA", await world.signIn(a.accountant)], ["11 minutes old", await world.signIn(a.accountant, { mfaAge: 660 })]]) {
    const res = await refund(paymentId, 1, { as });
    assert.deepEqual([res.status, res.json.code], [401, "mfa_required"], name);
  }
  assert.equal((await stored()).length, 0);
  assert.equal((await refund(paymentId, 1, { as: await world.signIn(a.accountant, { mfaAge: 540 }) })).status, 201);
});

test("a repeat needs what the first request needed, so a key is no way around MFA", async () => {
  const [paymentId, key] = [await paid(), randomUUID()];
  assert.equal((await refund(paymentId, 1, { key })).status, 201);
  assert.equal((await refund(paymentId, 1, { key, as: await world.signIn(a.accountant) })).json.code, "mfa_required");
});

test("an Idempotency-Key is always required, also with a token (SC-RFD-1.3)", async () => {
  const paymentId = await paid();
  for (const as of [token, apiToken]) {
    for (const headers of [{}, { "idempotency-key": "" }, { "idempotency-key": "x".repeat(15) }, { "idempotency-key": "x".repeat(65) }]) {
      assert.equal((await refund(paymentId, 1, { as, headers })).status, 400);
    }
  }
  assert.equal((await stored()).length, 0);
});

test("the same key gives the first answer and one refund, also for copies at the same moment", async () => {
  const [paymentId, key] = [await paid(), randomUUID()];
  const answers = await Promise.all(Array.from({ length: 5 }, () => refund(paymentId, 1000, { key })));
  assert.deepEqual(answers.map(({ status }) => status), Array(5).fill(201));
  assert.equal(new Set(answers.map(({ text }) => JSON.stringify(Object.entries(JSON.parse(text)).sort()))).size, 1);
  await settle(answers[0].json.id, "succeeded");
  assert.deepEqual((await refund(paymentId, 1000, { key })).json, answers[0].json); // the first answer, not today's state
  assert.equal((await stored()).length, 1);
});

test("the same key for anything else is refused, and other organizations have their own keys", async () => {
  const [paymentId, other, key] = [await paid(), await paid(), randomUUID()];
  assert.equal((await refund(paymentId, 1000, { key })).status, 201);
  for (const res of [await refund(paymentId, 1001, { key }), await refund(other, 1000, { key }), await refund(paymentId, 1000, { key, reason: "Another reason" }),
    await world.call("POST", `/v1/orgs/${a.id}/invoices/${(await world.addInvoice(a)).id}/credit-notes`, {
      token, body: { amount: 1000, reason: "Damaged goods" }, headers: { "idempotency-key": key } })]) {
    assert.deepEqual([res.status, res.json.code], [409, "idempotency_key_reused"]);
  }
  assert.equal((await stored()).length, 1);
  assert.equal((await refund(await paid(b), 1000, { key, org: b, as: await world.signIn(b.owner, { mfaAge: 5 }) })).status, 201);
});

test("a refused request leaves its key free", async () => {
  const [paymentId, key] = [await paid(), randomUUID()];
  const { json: { id } } = await refund(paymentId, PAID);
  assert.equal((await refund(paymentId, 500, { key })).status, 409);
  await settle(id, "failed");
  assert.equal((await refund(paymentId, 500, { key })).status, 201);
});

test("with API tokens an organization makes 5 refunds a day, and the owners hear of each (SC-RFD-1.4, AB-65)", async () => {
  const paymentId = await paid();
  await world.join(a.id, a.owner, "second@nile.test", "owner");
  const [web, key] = [await refund(paymentId, 1), randomUUID()];
  assert.equal(web.status, 201); // a refund with MFA doesn't use the tokens' allowance
  world.mail.length = 0;
  for (let i = 1; i <= 5; i += 1) assert.equal((await refund(paymentId, 100 + i, { as: apiToken, ...(i === 5 && { key }) })).status, 201, `refund ${i}`);
  const sixth = await refund(paymentId, 106, { as: apiToken });
  assert.deepEqual([sixth.status, sixth.json.code], [429, "refund_limit"]);
  assert.equal((await refund(paymentId, 105, { as: apiToken, key })).status, 201); // a repeat is no new refund
  // The organization is counted, whichever key it is, and whoever made it.
  const another = await world.tokenFor(await world.addKey(a, ["refunds:write"], { as: "second@nile.test" }));
  assert.equal((await refund(paymentId, 1, { as: another })).status, 429);
  const notices = () => world.mail.filter(({ kind }) => kind === "moneyNotice");
  await world.until(() => notices().length >= 10, "5 emails to 2 owners");
  assert.equal((await stored()).filter(({ via_api_token: viaToken }) => viaToken).length, 5);
  for (const owner of [a.owner, "second@nile.test"]) {
    assert.deepEqual(world.mail.filter(({ email, kind }) => email === owner && kind === "moneyNotice").map(({ change }) => /USD [\d.]+/.exec(change)[0]).sort(),
      ["USD 1.01", "USD 1.02", "USD 1.03", "USD 1.04", "USD 1.05"]);
  }
  assert.equal(notices().length, 10);
  assert.ok(world.logs.some(({ event, alert, viaApiToken, count }) => event === "payment.refund_limit" && alert && viaApiToken && count === 5));
  assert.equal((await refund(paymentId, 1)).status, 201); // people can go on
  await world.db.inspect("UPDATE refunds SET requested_at = requested_at - interval '24 hours'");
  assert.equal((await refund(paymentId, 1, { as: apiToken })).status, 201);
});

test("6 refunds at once with a token are still 5", async () => {
  const paymentId = await paid();
  const answers = await Promise.all(Array.from({ length: 6 }, () => refund(paymentId, 1, { as: apiToken })));
  assert.deepEqual(answers.map(({ status }) => status).sort(), [201, 201, 201, 201, 201, 429]);
});

test("a token without the scope, or from another organization, refunds nothing (SC-API-2.1)", async () => {
  const paymentId = await paid();
  const others = await world.tokenFor(await world.addKey(a, ["payments:read", "invoices:write"]));
  const foreign = await world.tokenFor(await world.addKey(b, ["refunds:write"]));
  for (const as of [others, foreign]) assert.equal((await refund(paymentId, 1, { as })).status, 404);
  assert.equal((await stored()).length, 0);
});

test("a token is no way around MFA anywhere else, and no Keycloak token can claim to be one", async () => {
  assert.equal((await world.call("PUT", `/v1/orgs/${a.id}/sso`, { token: apiToken, body: {} })).status, 401);
  const claiming = await world.keycloak.sign({ claims: {
    sub: world.keycloak.users.get(a.accountant).subject, email: a.accountant, auth_time: seconds(1), acr: "password", apiToken: true, api_token: true, scope: "refunds:write" } });
  assert.equal((await refund(await paid(), 1, { as: claiming })).json.code, "mfa_required");
});

test("an organization makes at most 20 refunds a day, and the owners hear when it does (sensitive-flows.md)", async () => {
  const paymentId = await paid();
  for (let i = 1; i <= 20; i += 1) assert.equal((await refund(paymentId, 1)).status, 201, `refund ${i}`);
  assert.equal((await refund(paymentId, 1)).json.code, "refund_limit");
  assert.match((await world.mailTo(a.owner, "moneyNotice")).change, /20 refunds/);
  // Another organization isn't affected.
  assert.equal((await refund(await paid(b), 1, { org: b, as: await world.signIn(b.owner, { mfaAge: 5 }) })).status, 201);
});

test("if the email can't be sent, the refund stands and the failure is logged", async () => {
  world.state.mailFails = true;
  try {
    assert.equal((await refund(await paid(), 1, { as: apiToken })).status, 201);
    await world.logged("org.owner_notice_failed");
  } finally {
    world.state.mailFails = false;
  }
});
