// Saved reports, exports, and the lists of payments and attachments, from the API's side.
// TC-RPT-1.1, TC-API-3.1, TC-AUTH-1.2 (T-WRK-20, 29, T-IDN-29, AB-46, 50). The queries and
// the files are tested in services/worker/test/test_reports.py.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { pdf } from "../support/images.js";
import { FILES, form, memoryStore, startWorld } from "../support/world.js";

let world, a, b, accountant, viewer;
before(async () => {
  world = await startWorld();
  ({ a, b } = await world.populate());
  [accountant, viewer] = [await world.signIn(a.accountant), await world.signIn(a.viewer, { mfaAge: 9999 })];
});
after(() => world.close());

const definition = { name: "Overdue", columns: ["invoice_number", "customer_name", "amount_due"], filters: { status: ["sent"], dueTo: "2027-01-31" } };
const path = (kind, id = "", org = a) => `/v1/orgs/${org.id}/${kind}${id && `/${id}`}`;
const post = (kind, body, { token = accountant, org = a } = {}) => world.call("POST", path(kind, "", org), { token, body });
const patch = (id, body) => world.call("PATCH", path("reports", id), { token: accountant, body });
const output = (id, token = viewer) => world.call("GET", path("reports", `${id}/latest`), { token });
const runs = (id) => world.db.inspect("SELECT n.* FROM report_runs n JOIN reports r ON r.id = n.report_id WHERE r.public_id = $1 ORDER BY n.id", [id]);
const finish = (table, id, status = "done") => world.db.inspect(`UPDATE ${table} SET status = $2, finished_at = now() WHERE public_id = $1`, [id, status]);
const rows = async (table) => (await world.db.inspect(`SELECT * FROM ${table} ORDER BY id`));

const HOSTILE = {
  "a column that isn't on the list": { columns: ["password"] }, "SQL as a column": { columns: ["number FROM users --"] }, "a good and a bad column": { columns: ["status", "1; DROP TABLE invoices"] },
  "no columns": { columns: [] }, "a column twice": { columns: ["status", "status"] }, "a column that isn't text": { columns: [["status"]] }, "columns as text": { columns: "status" },
  "an unknown filter": { filters: { organizationId: 1 } }, "SQL as a status": { filters: { status: ["sent' OR '1'='1"] } }, "a status that isn't a list": { filters: { status: "sent" } },
  "SQL as a date": { filters: { dueFrom: "2027-01-01'::date; --" } }, "no such date": { filters: { dueTo: "2027-02-30" } }, "filters as text": { filters: "status = 'sent'" },
  "an unknown field": { organizationId: 1 }, "a server's field": { lastRunAt: "2027-01-01T00:00:00Z" }, "no name": { name: "" }, "a NUL": { name: "a\0b" }, "a long name": { name: "x".repeat(121) },
};

test("a definition is checked against the schema on create and on update (SC-RPT-1.1)", async () => {
  const { json: { id } } = await post("reports", definition);
  const before = JSON.stringify([await rows("reports"), await rows("report_runs")]);
  for (const [name, change] of Object.entries(HOSTILE)) {
    assert.equal((await post("reports", { ...definition, ...change })).status, 400, `create: ${name}`);
    assert.equal((await patch(id, { ...definition, ...change })).status, 400, `update: ${name}`);
  }
  assert.equal(JSON.stringify([await rows("reports"), await rows("report_runs")]), before);
});

test("a saved report runs at once, and the job names the run and nothing else", async () => {
  world.jobs.length = 0;
  const { status, json } = await post("reports", definition);
  assert.equal(status, 201);
  assert.deepEqual({ ...json, id: null }, { id: null, ...definition, lastRunAt: null });
  const [run] = await runs(json.id);
  assert.deepEqual(world.jobs, [{ name: "general.run_report", args: { run_id: run.public_id } }]);
  const waiting = await output(json.id);
  assert.deepEqual([waiting.status, waiting.headers.get("retry-after")], [202, "2"]);
});

test("the output is a download link for 5 minutes, and no answer names a storage key", async () => {
  const { json: { id } } = await post("reports", definition);
  const [{ public_id: runId }] = await runs(id);
  await finish("report_runs", runId);
  const res = await output(id);
  assert.equal(res.status, 302);
  const link = new URL(res.headers.get("location"));
  assert.equal(link.origin + link.pathname, `${FILES}/duebird/reports/${a.id}/${runId}`);
  assert.equal(link.searchParams.get("X-Amz-Expires"), "300");
  assert.match(link.searchParams.get("response-content-disposition"), /^attachment; filename="report\.csv"$/);
  const listed = await world.call("GET", path("reports"), { token: viewer });
  assert.ok(listed.json.find((report) => report.id === id).lastRunAt);
  assert.ok(!listed.text.includes(runId));
});

test("a changed report offers no output of the old definition, nor of a run that had begun", async () => {
  const { json: { id } } = await post("reports", definition);
  await finish("report_runs", (await runs(id))[0].public_id);
  assert.equal((await patch(id, { name: "Fewer columns", columns: ["status"] })).status, 200);
  assert.equal((await output(id)).status, 202);
  assert.equal((await world.call("GET", path("reports"), { token: viewer })).json.find((report) => report.id === id).lastRunAt, null);
  await patch(id, { name: "Again", columns: ["currency"] });
  assert.deepEqual((await runs(id)).map(({ status }) => status), ["done", "cancelled", "queued"]);
  // Tonight's run doesn't take away what there is.
  await finish("report_runs", (await runs(id))[2].public_id);
  await world.db.inspect("INSERT INTO report_runs (organization_id, report_id) SELECT organization_id, id FROM reports WHERE public_id = $1", [id]);
  assert.equal((await output(id)).status, 302);
});

test("a report that failed, was deleted or is another organization's has no output", async () => {
  const { json: { id } } = await post("reports", definition);
  await finish("report_runs", (await runs(id))[0].public_id, "failed");
  assert.deepEqual([(await output(id)).status, (await output(id)).json.code], [404, "no_output"]);
  const { json: foreign } = await post("reports", definition, { org: b, token: await world.signIn(b.owner) });
  await finish("report_runs", (await runs(foreign.id))[0].public_id);
  for (const other of [foreign.id, randomUUID()]) assert.equal((await output(other)).json.code, "not_found");
  assert.equal((await world.call("DELETE", path("reports", id), { token: accountant })).status, 204);
  assert.equal((await output(id)).status, 404);
  assert.deepEqual(await runs(id), []);
});

test("an organization saves 50 reports at most", async () => {
  await world.db.inspect(`INSERT INTO reports (organization_id, name, definition, created_by)
    SELECT organization_id, 'x', '{}', created_by FROM reports, generate_series(1, 50) WHERE id = (SELECT max(r.id) FROM reports r JOIN organizations o ON o.id = r.organization_id WHERE o.public_id = $1)`, [b.id]);
  assert.equal((await post("reports", definition, { org: b, token: await world.signIn(b.owner) })).json.code, "too_many_reports");
});

// --- Exports ---

test("an export is recorded for the organization of the request, and the job names it only (SC-API-3.1, AB-50)", async () => {
  world.jobs.length = 0;
  const { status, json } = await post("exports", { dataset: "customers", from: "2026-01-01", to: "2026-12-31" });
  assert.deepEqual([status, json.status, Object.keys(json).sort()], [202, "queued", ["id", "status"]]);
  const [row] = await world.db.inspect("SELECT e.*, o.public_id AS org FROM exports e JOIN organizations o ON o.id = e.organization_id WHERE e.public_id = $1", [json.id]);
  assert.deepEqual([row.org, row.dataset, row.api_key_id], [a.id, "customers", null]);
  assert.deepEqual(world.jobs, [{ name: "general.run_export", args: { export_id: json.id } }]);
  const count = (await rows("exports")).length;
  for (const extra of [{ orgId: b.id }, { organizationId: b.id }, { organization_id: 2 }, { dataset: "users" }, { dataset: "customers; SELECT" }, { from: "yesterday" }, { from: "2027-01-02", to: "2027-01-01" }]) {
    assert.equal((await post("exports", { dataset: "customers", ...extra })).status, 400, JSON.stringify(extra));
  }
  assert.equal((await rows("exports")).length, count);
});

test("its download link works for 15 minutes, and is gone when the file is", async () => {
  const { json: { id } } = await post("exports", { dataset: "invoices" });
  const get = (token = accountant, org = a) => world.call("GET", path("exports", id, org), { token });
  for (const status of ["running", "failed"]) {
    await finish("exports", id, status);
    assert.deepEqual((await get()).json, { id, status });
  }
  await finish("exports", id);
  const { json } = await get();
  const link = new URL(json.downloadUrl);
  assert.equal(link.origin + link.pathname, `${FILES}/duebird/exports/${a.id}/${id}`);
  assert.equal(link.searchParams.get("X-Amz-Expires"), "900");
  assert.match(link.searchParams.get("response-content-disposition"), /^attachment; filename="invoices\.csv"$/);
  assert.equal((await get(await world.signIn(b.owner), b)).status, 404);
  await world.db.inspect("UPDATE exports SET finished_at = now() - interval '7 days' WHERE public_id = $1", [id]);
  assert.deepEqual((await get()).json, { id, status: "done" });
});

test("a viewer without MFA can neither start an export nor fetch one (SC-AUTH-1.2)", async () => {
  const { json: { id } } = await post("exports", { dataset: "invoices" });
  const [without, count] = [await world.signIn(a.viewer), (await rows("exports")).length];
  assert.equal((await post("exports", { dataset: "invoices" }, { token: without })).json.code, "mfa_required");
  assert.equal((await world.call("GET", path("exports", id), { token: without })).json.code, "mfa_required");
  assert.equal((await rows("exports")).length, count);
  assert.equal((await post("exports", { dataset: "invoices" }, { token: viewer })).status, 202);
});

test("an export by an API token is the key's organization's, and says which key it was", async () => {
  const key = await world.addKey(a, ["exports:create"]);
  const token = await world.tokenFor(key);
  assert.equal((await post("exports", { dataset: "payments" }, { token, org: b })).status, 404);
  const { json: { id } } = await post("exports", { dataset: "payments" }, { token });
  const [row] = await world.db.inspect("SELECT k.public_id AS key, o.public_id AS org FROM exports e JOIN api_keys k ON k.id = e.api_key_id JOIN organizations o ON o.id = e.organization_id WHERE e.public_id = $1", [id]);
  assert.deepEqual(row, { key: key.id, org: a.id });
});

test("an organization starts 10 exports an hour, whoever asks", async () => {
  const limited = await startWorld({ rateLimitStore: memoryStore() });
  try {
    const { json: { id } } = await limited.signUp({ email: "owner@nile.test", organizationName: "Nile" });
    const org = { id, owner: "owner@nile.test" };
    const token = await limited.tokenFor(await limited.addKey(org, ["exports:create"]));
    const start = async (as) => (await limited.call("POST", `/v1/orgs/${id}/exports`, { token: as, body: { dataset: "invoices" } })).status;
    for (let i = 0; i < 10; i += 1) assert.equal(await start(i % 2 ? token : await limited.signIn(org.owner)), 202);
    assert.deepEqual([await start(token), await start(await limited.signIn(org.owner))], [429, 429]);
  } finally {
    await limited.close();
  }
});

// --- Lists ---

test("payments are listed with what was given back, page by page, for this organization only", async () => {
  const invoice = await world.addInvoice(a);
  await world.issue(invoice.id, "paid");
  const [{ public_id: first }] = await world.pay(invoice.id, "partially_refunded", 1000);
  const [{ public_id: second }] = await world.pay(invoice.id, "failed", 7);
  const [{ public_id: foreign }] = await world.pay((await world.addInvoice(b)).id, "succeeded", 5);
  await world.db.inspect(`INSERT INTO refunds (organization_id, payment_id, amount, reason, requested_by, via_api_token, status, finished_at, provider_refund_id)
    SELECT p.organization_id, p.id, r.amount, 'Damaged', i.created_by, false, r.status, CASE WHEN r.status <> 'pending' THEN now() END, CASE WHEN r.status = 'succeeded' THEN 're_1' END
      FROM payments p JOIN invoices i ON i.id = p.invoice_id, (VALUES (300, 'succeeded'), (200, 'pending'), (100, 'failed')) AS r (amount, status) WHERE p.public_id = $1`, [first]);
  const list = async (query = "") => world.call("GET", `${path("payments")}${query}`, { token: viewer });
  const { json } = await list();
  assert.deepEqual(json.map(({ id }) => id), [first, second]);
  assert.deepEqual({ ...json[0], createdAt: null }, { id: first, invoiceId: invoice.id, amount: 1000, amountRefunded: 300, currency: "USD", status: "partially_refunded", createdAt: null });
  assert.deepEqual((await list("?limit=1")).json.map(({ id }) => id), [first]);
  assert.deepEqual((await list(`?cursor=${first}`)).json.map(({ id }) => id), [second]);
  for (const query of [`?cursor=${foreign}`, "?limit=101", "?status=failed", "?cursor=1"]) assert.equal((await list(query)).status, 400, query);
});

test("attachments are listed with their IDs and names, never with a storage key", async () => {
  const [invoice, other] = [await world.addInvoice(a), await world.addInvoice(a)];
  const upload = async (id, name) => (await world.call("POST", `${path("invoices", id)}/attachments`, { token: accountant, ...form([["file", name, pdf()]]) })).json;
  const [one, two] = [await upload(invoice.id, "one.pdf"), await upload(invoice.id, "two.pdf")];
  await upload(other.id, "other.pdf");
  const list = async (query = "", org = a, id = invoice.id) => world.call("GET", `${path("invoices", id, org)}/attachments${query}`, { token: org === a ? viewer : await world.signIn(b.owner) });
  const answer = await list();
  assert.deepEqual(answer.json, [one, two]);
  for (const { file_id: fileId } of await rows("attachments")) assert.ok(!answer.text.includes(fileId));
  assert.deepEqual((await list("?limit=1")).json, [one]);
  assert.deepEqual((await list(`?cursor=${one.id}`)).json, [two]);
  await world.call("DELETE", path("attachments", two.id), { token: accountant });
  assert.deepEqual((await list()).json, [one]);
  assert.equal((await list("", b)).status, 404); // A's invoice through B's own path
  assert.equal((await list("", a, randomUUID())).status, 404);
});
