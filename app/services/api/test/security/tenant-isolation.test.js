// Organization A can't reach organization B's data. TC-X.3, TC-ORG-4.1
// (T-TEN-08, T-TEN-16, T-TEN-34, T-TEN-35).
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { createDatabase } from "../../src/db/database.js";
import { createRepositories } from "../../src/db/repositories.js";
import { delta, nile, startWorld } from "../support/world.js";

let world, a, b;
before(async () => {
  world = await startWorld();
  await world.signUp(nile);
  await world.signUp(delta);
  const contextOf = async (org) => {
    const { user, memberships } = await world.db.database.resolveCaller(world.keycloak.users.get(org.email).subject);
    return { ...memberships[0], userId: user.id };
  };
  a = await contextOf(nile);
  b = await contextOf(delta);
});
after(() => world.close());

test("each owner sees only their own organization, whatever the request names", async () => {
  const [rowB] = await world.db.inspect("SELECT id, public_id FROM organizations WHERE name = $1", [delta.organizationName]);
  const token = await world.signIn(nile.email);
  const guesses = [
    ["/v1/me", {}],
    [`/v1/me?orgId=${rowB.public_id}&organizationId=${rowB.id}`, {}],
    ["/v1/me", { "x-org-id": String(rowB.id), "x-organization-id": rowB.public_id }],
  ];
  for (const [path, headers] of guesses) {
    const res = await world.call("GET", path, { token, headers });
    assert.equal(res.status, 200);
    assert.equal(res.json.email, nile.email);
    assert.deepEqual(res.json.memberships.map((m) => m.orgName), [nile.organizationName]);
    assert.ok(!res.text.includes(rowB.public_id));
  }
});

test("concurrent requests for A and B never mix", async () => {
  const tokens = [await world.signIn(nile.email), await world.signIn(delta.email)];
  const answers = await Promise.all(Array.from({ length: 20 }, (_, i) =>
    world.call("GET", "/v1/me", { token: tokens[i % 2] })));
  answers.forEach((res, i) => assert.equal(res.json.email, [nile, delta][i % 2].email));
});

test("the repository doesn't return B's user to A, even with the right ID", async () => {
  assert.notEqual(a.organizationId, b.organizationId);
  const find = (context, userId) => world.db.database.withOrganization(context, ({ members }) => members.findByUser(userId));
  assert.equal((await find(b, b.userId)).email, delta.email); // control: the ID is real
  assert.equal(await find(a, b.userId), null);
});

test("the repository can't be used without an organization", async () => {
  for (const context of [undefined, {}, { organizationId: "" }, { organizationId: "1 OR 1=1" }]) {
    await assert.rejects(world.db.database.withOrganization(context, () => assert.fail("ran")), TypeError);
  }
});

// There are two layers, and each hides a failure of the other. The next tests
// switch one off to check the other alone.
test("the repository's own filter holds without row-level security", async () => {
  const asSuperuser = async (text, values) => ({ rows: await world.db.inspect(text, values) });
  assert.equal((await createRepositories(asSuperuser, b).members.findByUser(b.userId)).email, delta.email); // control
  assert.equal(await createRepositories(asSuperuser, a).members.findByUser(b.userId), null);
});

test("the organization ends with its transaction, even if the reset is lost", async () => {
  const noReset = createDatabase({
    async connect() {
      const client = await world.db.pool.connect();
      return { ...client, query: async (text, values) => (text.startsWith("RESET") ? undefined : client.query(text, values)) };
    },
  });
  await noReset.withOrganization(a, ({ members }) => members.findByUser(a.userId));
  await assert.rejects(asApi(null, "SELECT * FROM users"));
});

// Row-level security, tested on its own: these queries forget their filter.
async function asApi(organizationId, text, values) {
  const client = await world.db.pool.connect();
  try {
    await client.query("BEGIN");
    if (organizationId) await client.query("SELECT set_config('app.current_org', $1, true)", [organizationId]);
    return (await client.query(text, values)).rows;
  } finally {
    await client.query("ROLLBACK");
    client.release();
  }
}

test("a query with no filter still returns only the current organization", async () => {
  assert.deepEqual((await asApi(a.organizationId, "SELECT email FROM users")).map((r) => r.email), [nile.email]);
  assert.deepEqual((await asApi(a.organizationId, "SELECT name FROM organizations")).map((r) => r.name), [nile.organizationName]);
  assert.equal((await world.db.inspect("SELECT 1 FROM users")).length, 2); // control: both exist
});

test("a query with no organization set fails, including on a reused connection", async () => {
  for (const table of ["users", "organizations", "memberships", "customers", "invoices", "invoice_line_items", "payments", "invoice_sends", "pay_links", "abuse_reports", "checkout_sessions", "invoice_pdfs", "refunds", "credit_notes", "idempotency_keys",
    "attachments", "webhook_endpoints", "webhook_deliveries", "reminder_settings", "reminders", "reminder_messages", "audit_events", "referrals", "reports", "report_runs", "exports"]) await assert.rejects(asApi(null, `SELECT * FROM ${table}`));
});

test("A can't write into B, table by table", async () => {
  const org = b.organizationId;
  for (const [text, values] of [
    ["INSERT INTO memberships (organization_id, user_id, role) VALUES ($1, $2, 'owner')", [org, a.userId]],
    ["INSERT INTO invites (organization_id, email, role, token_hash, invited_by, expires_at) VALUES ($1, 'x', 'owner', 'x', $2, now())", [org, a.userId]],
    ["INSERT INTO sso_configs (organization_id, protocol, issuer, version) VALUES ($1, 'saml', 'x', gen_random_uuid())", [org]],
    ["INSERT INTO sso_domains (organization_id, domain, txt_token) VALUES ($1, 'x', 'x')", [org]],
    ["INSERT INTO user_identities (organization_id, user_id, subject) VALUES ($1, $2, 'x')", [org, a.userId]],
  ]) await assert.rejects(asApi(a.organizationId, text, values), /row-level security/, text);
  // Updates and deletes find nothing to change.
  for (const text of [
    "UPDATE memberships SET role = 'viewer' WHERE organization_id = $1 RETURNING id",
    "UPDATE users SET sessions_ended_at = now() WHERE id IN (SELECT user_id FROM memberships WHERE organization_id = $1) RETURNING id",
  ]) assert.deepEqual(await asApi(a.organizationId, text, [org]), []);
});

test("a user row can't be changed outside an organization the person is in", async () => {
  assert.deepEqual(await asApi(a.organizationId, "UPDATE users SET sessions_ended_at = now() WHERE id = $1 RETURNING id", [b.userId]), []);
  assert.equal((await asApi(b.organizationId, "UPDATE users SET sessions_ended_at = now() WHERE id = $1 RETURNING id", [b.userId])).length, 1); // control
  for (const text of ["UPDATE users SET email = 'x'", "INSERT INTO users (email, display_name) VALUES ('x', 'x')", "DELETE FROM users"]) {
    await assert.rejects(asApi(a.organizationId, text), /permission denied/, text);
  }
});

test("pending signups can't be read, only used with their token", async () => {
  await assert.rejects(asApi(a.organizationId, "SELECT * FROM signups"), /permission denied/);
});

// Row-level security skips a table's owner, and FORCE is off because
// resolve_caller depends on that (ADR-002, spike 1). So the design holds only
// while the API's role isn't an owner, directly or through another role.
// Superusers count as members of every role, so this covers them too.
test("duebird_api owns nothing and can't become an owner or skip row-level security", async () => {
  const owned = (role) => world.db.inspect(`
    SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname NOT LIKE 'pg\\_%' AND n.nspname <> 'information_schema'
       AND pg_has_role($1, c.relowner, 'MEMBER')`, [role]);
  const tables = (await owned("duebird_migrator")).map((row) => row.relname);
  assert.ok(tables.includes("users") && tables.includes("organizations")); // control: the query finds owners
  assert.deepEqual(await owned("duebird_api"), []);
  assert.deepEqual(
    await world.db.inspect("SELECT rolsuper, rolbypassrls, rolcreaterole FROM pg_roles WHERE rolname = 'duebird_api'"),
    [{ rolsuper: false, rolbypassrls: false, rolcreaterole: false }]);
});

test("every table with an organization has row-level security and a policy", async () => {
  const unprotected = await world.db.inspect(`
    SELECT c.relname FROM pg_class c
     WHERE c.relkind IN ('r', 'p') AND c.relnamespace = 'public'::regnamespace
       AND c.relname <> 'schema_migrations'
       AND NOT (c.relrowsecurity AND EXISTS (SELECT 1 FROM pg_policy p WHERE p.polrelid = c.oid))`);
  assert.deepEqual(unprotected, []);
});

// --- Customers and invoices, each layer on its own ---

const billing = async () => {
  const orgs = {};
  for (const [key, context, { email }] of [["a", a, nile], ["b", b, delta]]) {
    const invoice = await world.addInvoice({ id: context.organizationPublicId, owner: email });
    await world.pay(invoice.id);
    orgs[key] = invoice;
  }
  return orgs;
};

test("row-level security alone hides and protects B's customers, invoices, line items and payments", async () => {
  const { b: foreign } = await billing();
  const [{ id: invoiceId, customer_id: customerId }] = await world.db.inspect("SELECT id, customer_id FROM invoices WHERE public_id = $1", [foreign.id]);
  for (const table of ["customers", "invoices", "invoice_line_items", "payments"]) {
    const rows = await asApi(a.organizationId, `SELECT organization_id FROM ${table}`);
    assert.ok(rows.length > 0, table);
    assert.ok(rows.every((row) => String(row.organization_id) === a.organizationId), table);
  }
  for (const [text, values] of [
    ["UPDATE customers SET name = 'x' WHERE id = $1 RETURNING id", [customerId]],
    ["DELETE FROM customers WHERE id = $1 RETURNING id", [customerId]],
    ["UPDATE invoices SET status = 'void' WHERE id = $1 RETURNING id", [invoiceId]],
    ["DELETE FROM invoice_line_items WHERE invoice_id = $1 RETURNING id", [invoiceId]],
  ]) assert.deepEqual(await asApi(a.organizationId, text, values), [], text);
  const org = b.organizationId;
  for (const [text, values] of [
    ["INSERT INTO customers (organization_id, name) VALUES ($1, 'x')", [org]],
    ["INSERT INTO invoices (organization_id, number, due_date, subtotal, tax, total, created_by) VALUES ($1, 'x', now(), 0, 0, 0, $2)", [org, a.userId]],
    ["INSERT INTO invoice_line_items (organization_id, invoice_id, position, description, quantity, unit_amount) VALUES ($1, $2, 9, 'x', 1, 1)", [org, invoiceId]],
  ]) await assert.rejects(asApi(a.organizationId, text, values), /row-level security/, text);
});

test("A's rows can't point at B's customer or invoice", async () => {
  const { b: foreign } = await billing();
  const [{ id: invoiceId, customer_id: customerId }] = await world.db.inspect("SELECT id, customer_id FROM invoices WHERE public_id = $1", [foreign.id]);
  const org = a.organizationId;
  for (const [text, values] of [
    ["INSERT INTO invoices (organization_id, number, customer_id, due_date, subtotal, tax, total, created_by) VALUES ($1, 'x', $2, now(), 0, 0, 0, $3)", [org, customerId, a.userId]],
    ["INSERT INTO invoice_line_items (organization_id, invoice_id, position, description, quantity, unit_amount) VALUES ($1, $2, 9, 'x', 1, 1)", [org, invoiceId]],
  ]) await assert.rejects(asApi(org, text, values), /foreign key/, text);
});

test("the billing repositories' own filters hold without row-level security", async () => {
  const { a: own, b: foreign } = await billing();
  const asSuperuser = async (text, values) => ({ rows: await world.db.inspect(text, values) });
  const mine = createRepositories(asSuperuser, a);
  const [{ id }] = await world.db.inspect("SELECT id FROM invoices WHERE public_id = $1", [foreign.id]);
  assert.ok(await mine.invoices.find(own.id) && await mine.customers.find(own.customerId)); // control
  for (const found of [
    await mine.invoices.find(foreign.id), await mine.invoices.lock(foreign.id), await mine.invoices.void(id),
    await mine.customers.find(foreign.customerId), await mine.customers.hold(foreign.customerId),
    await mine.customers.update(foreign.customerId, { name: "x" }),
  ]) assert.equal(found, null);
  assert.equal(await mine.customers.remove(foreign.customerId), false);
  assert.deepEqual(await mine.invoices.lineItems(id), []);
  assert.ok((await mine.invoices.list({ limit: 100 })).every((invoice) => invoice.publicId !== foreign.id));
  assert.ok((await mine.customers.list({ limit: 100 })).every((customer) => customer.publicId !== foreign.customerId));
});

test("the API's role can't set payment fields or write payments", async () => {
  for (const text of [
    "UPDATE invoices SET amount_paid = 1", "UPDATE invoices SET amount_credited = 1", "UPDATE invoices SET issued_at = now()",
    "UPDATE customers SET credit_balance = 1", "UPDATE payments SET amount = 1", "DELETE FROM payments", "DELETE FROM invoices",
    "INSERT INTO payments (amount) VALUES (1)",
  ]) await assert.rejects(asApi(a.organizationId, text), /permission denied/, text);
});

// --- Attachments, webhooks and reminders, each layer on its own ---

// One of each in both organizations. Resolves to the IDs of B's.
async function extras() {
  const { b: { id: foreign } } = await billing();
  await world.db.inspect(`INSERT INTO attachments (organization_id, invoice_id, file_id, file_name, content_type, size, uploaded_by)
    SELECT organization_id, id, gen_random_uuid(), 'x.pdf', 'application/pdf', 1, created_by FROM invoices`);
  await world.db.inspect(`INSERT INTO webhook_endpoints (organization_id, url, events, secret_salt, created_by)
    SELECT DISTINCT organization_id, 'https://x.test/', ARRAY['invoice.paid'], decode(repeat('ab', 32), 'hex'), created_by FROM invoices`);
  await world.db.inspect("INSERT INTO webhook_deliveries (organization_id, endpoint_id, event_type, data) SELECT organization_id, id, 'invoice.paid', '{}' FROM webhook_endpoints");
  await world.db.inspect("INSERT INTO reminder_settings (organization_id, enabled, days_after_due, channels) SELECT id, false, '{9}', '{}' FROM organizations ON CONFLICT DO NOTHING");
  await world.db.inspect("INSERT INTO reminders (organization_id, invoice_id, requested_by) SELECT organization_id, id, created_by FROM invoices");
  await world.db.inspect("INSERT INTO reminder_messages (organization_id, reminder_id, channel, recipient) SELECT organization_id, id, 'sms', '+201000000000' FROM reminders ON CONFLICT DO NOTHING");
  const [ids] = await world.db.inspect(`SELECT i.id AS invoice, r.id AS reminder, a.public_id AS attachment, e.public_id AS endpoint
    FROM invoices i JOIN reminders r ON r.invoice_id = i.id JOIN attachments a ON a.invoice_id = i.id JOIN webhook_endpoints e ON e.organization_id = i.organization_id WHERE i.public_id = $1 LIMIT 1`, [foreign]);
  return ids;
}

test("row-level security alone hides and protects B's attachments, endpoints and reminders", async () => {
  const foreign = await extras();
  for (const table of ["attachments", "webhook_endpoints", "reminder_settings", "reminders", "reminder_messages"]) {
    const rows = await asApi(a.organizationId, `SELECT organization_id FROM ${table}`);
    assert.ok(rows.length > 0, table);
    assert.ok(rows.every((row) => String(row.organization_id) === a.organizationId), table);
  }
  for (const [text, values] of [
    ["UPDATE attachments SET deleted_at = now() WHERE public_id = $1 RETURNING id", [foreign.attachment]], ["DELETE FROM attachments WHERE public_id = $1 RETURNING id", [foreign.attachment]],
    ["UPDATE webhook_endpoints SET status = 'deleted' WHERE public_id = $1 RETURNING id", [foreign.endpoint]],
    ["UPDATE reminder_messages SET recipient = NULL WHERE reminder_id = $1 RETURNING id", [foreign.reminder]],
    ["UPDATE reminder_settings SET enabled = true WHERE organization_id = $1 RETURNING organization_id", [b.organizationId]],
  ]) assert.deepEqual(await asApi(a.organizationId, text, values), [], text);
  const [own, org] = [a.organizationId, b.organizationId];
  const attachment = "INSERT INTO attachments (organization_id, invoice_id, file_id, file_name, content_type, size, uploaded_by) VALUES ($1, $2, gen_random_uuid(), 'x', 'image/png', 1, $3)";
  const reminder = "INSERT INTO reminders (organization_id, invoice_id, requested_by) VALUES ($1, $2, $3)";
  const message = "INSERT INTO reminder_messages (organization_id, reminder_id, channel, recipient) VALUES ($1, $2, 'sms', 'x')";
  for (const [text, values] of [
    [attachment, [org, foreign.invoice, a.userId]], [reminder, [org, foreign.invoice, a.userId]], [message, [org, foreign.reminder]],
    ["INSERT INTO webhook_endpoints (organization_id, url, events, secret_salt, created_by) VALUES ($1, 'https://x', '{invoice.paid}', decode(repeat('ab', 32), 'hex'), $2)", [org, a.userId]],
    ["INSERT INTO reminder_settings (organization_id, enabled, days_after_due, channels) VALUES ($1, true, '{1}', '{sms}')", [org]],
  ]) await assert.rejects(asApi(own, text, values), /row-level security/, text);
  // Nor can A's rows point at B's invoice or reminder.
  for (const [text, values] of [[attachment, [own, foreign.invoice, a.userId]], [reminder, [own, foreign.invoice, a.userId]], [message, [own, foreign.reminder]]]) {
    await assert.rejects(asApi(own, text, values), /foreign key/, text);
  }
});

test("their repositories' own filters hold without row-level security", async () => {
  const foreign = await extras();
  const asSuperuser = async (text, values) => ({ rows: await world.db.inspect(text, values) });
  const [mine, theirs] = [createRepositories(asSuperuser, a), createRepositories(asSuperuser, b)];
  assert.ok(await theirs.attachments.find(foreign.attachment)); // control
  for (const found of [await mine.attachments.find(foreign.attachment), await mine.attachments.markDeleted(foreign.attachment), await mine.webhookEndpoints.remove(foreign.endpoint), await mine.reminders.active(foreign.invoice)]) {
    assert.equal(found, null);
  }
  assert.ok((await mine.webhookEndpoints.list()).every(({ publicId }) => publicId !== foreign.endpoint));
  const count = async (table, where = "true") => Number((await world.db.inspect(`SELECT count(*) AS n FROM ${table} WHERE organization_id = $1 AND ${where}`, [a.organizationId]))[0].n);
  assert.equal(await mine.webhookEndpoints.count(), await count("webhook_endpoints", "status <> 'deleted'"));
  assert.equal(await mine.reminders.smsToday(), await count("reminder_messages"));
  await mine.reminderSettings.save({ enabled: true, daysAfterDue: [1], channels: ["sms"] });
  assert.deepEqual(await theirs.reminderSettings.get(), { enabled: false, daysAfterDue: [9], channels: [] });
  await theirs.attachments.markDeleted(foreign.attachment);
  await mine.attachments.remove(foreign.attachment);
  assert.equal((await world.db.inspect("SELECT 1 FROM attachments WHERE public_id = $1", [foreign.attachment])).length, 1);
});
