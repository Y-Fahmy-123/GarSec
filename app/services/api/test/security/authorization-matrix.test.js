// The authorization matrix, cell by cell (TC-X.1, SC-X.1). Every expected answer
// comes from security/test-plan/authorization-matrix.csv, none from the code.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { parse } from "yaml";
import { decide, policy } from "../../src/auth/policy.js";
import { seconds } from "../support/keycloak.js";
import { pdf, PNG } from "../support/images.js";
import { form, invoiceFields, samlSettings, startWorld } from "../support/world.js";

const root = new URL("../../../../../", import.meta.url);
const contract = parse(await readFile(new URL("api/openapi.yaml", root), "utf8"));
const [header, ...lines] = (await readFile(new URL("security/test-plan/authorization-matrix.csv", root), "utf8")).trim().split(/\r?\n/);
const matrix = lines.map((line) => {
  const cells = line.split(",");
  return Object.fromEntries(header.split(",").map((name, i) => [name, cells[i]]));
});
const operations = Object.entries(contract.paths).flatMap(([path, methods]) =>
  Object.entries(methods).map(([method, operation]) => ({ method: method.toUpperCase(), path, ...operation })));

test("the matrix has a row for every operation inside an organization, and no others", () => {
  const inside = operations.filter(({ path }) => path.startsWith("/v1/orgs/{orgId}"));
  const key = ({ operationId, operation, method, path }) => `${operationId ?? operation} ${method} ${path}`;
  assert.deepEqual(matrix.map(key).sort(), inside.map(key).sort());
});

test("the policy matches the matrix and the contract for all 51 operations", () => {
  assert.equal(matrix.length, 51);
  assert.deepEqual(Object.keys(policy).sort(), matrix.map((row) => row.operation).sort());
  const now = Date.now();
  const age = (seconds) => ({ mfa: true, signedInAt: Math.floor(now / 1000) - seconds });
  const answers = { allow: "allow", 404: "not_found", "401 mfa_required": "mfa_required" };
  for (const row of matrix) {
    const { operation } = row;
    for (const role of ["owner", "accountant", "viewer"]) {
      assert.equal(decide({ operation, role, session: age(60), now }), answers[row[role]], `${operation} as ${role}`);
    }
    assert.equal(decide({ operation, role: "owner", session: age(660), now }), answers[row.owner_mfa_11min_old], `${operation}, old MFA`);
    const { "x-roles": roles } = operations.find(({ operationId }) => operationId === operation);
    assert.deepEqual(policy[operation].roles, roles.filter((role) => ["owner", "accountant", "viewer"].includes(role)), `${operation} x-roles`);
  }
});

const scopesOf = (row) => operations.find(({ operationId }) => operationId === row.operation)["x-api-key-scopes"] ?? [];
const EVERY_SCOPE = contract.components.schemas.Scope.enum;
const wrongScopes = (row) => EVERY_SCOPE.filter((scope) => !scopesOf(row).includes(scope));

test("for API tokens too, the policy matches the matrix and the contract", () => {
  const answers = { allow: "allow", 404: "not_found", 401: "unauthorized" };
  for (const row of matrix) {
    const { operation } = row;
    const [scope, ...others] = scopesOf(row);
    assert.equal(others.length, 0, operation);
    assert.equal(policy[operation].scope, scope, `${operation} x-api-key-scopes`);
    const ask = (scopes) => decide({ operation, role: null, session: { apiToken: true, scopes, mfa: false } });
    assert.equal(ask(scope ? [scope] : EVERY_SCOPE), answers[row.token_right_scope], `${operation}, right scope`);
    assert.equal(ask(wrongScopes(row)), answers[row.token_wrong_scope], `${operation}, every scope but the right one`);
    // Whatever role comes with it: only the scopes count.
    assert.equal(decide({ operation, role: "owner", session: { apiToken: true, scopes: wrongScopes(row), mfa: true, signedInAt: Date.now() / 1000 } }), answers[row.token_wrong_scope]);
  }
});

test("a viewer without MFA can't take data out (SC-AUTH-1.2)", () => {
  for (const operation of ["createExport", "getExport"]) {
    assert.equal(decide({ operation, role: "viewer", session: { mfa: false } }), "mfa_required");
    assert.equal(decide({ operation, role: "viewer", session: { mfa: true, signedInAt: 0 } }), "allow"); // however long ago
    assert.equal(decide({ operation, role: "accountant", session: { mfa: false } }), "allow");
  }
});

test("anything the policy doesn't know is refused", () => {
  const session = { mfa: true, signedInAt: Date.now() / 1000 };
  for (const role of ["staff", "", undefined, "constructor"]) assert.equal(decide({ operation: "getOrg", role, session }), "not_found");
  for (const operation of ["nothing", "constructor", undefined]) assert.equal(decide({ operation, role: "owner", session }), "not_found");
});

// --- Over HTTP, for the operations served so far ---

let world, a, b, domains, tokens;
before(async () => {
  world = await startWorld();
  ({ a, b } = await world.populate());
  await world.join(a.id, a.owner, "removed@nile.test", "owner");
  const removedToken = await world.signIn("removed@nile.test", { at: seconds(-60) }); // an old session
  // A role change signs its target out, so the target isn't one of the callers.
  for (const org of [a, b]) org.members.target = await world.join(org.id, org.owner, `target@${org.id}.test`, "viewer");
  // Mona's own provider at Delta; Nile has one too, for its own domain rows.
  domains = { a: await world.enableSso(a.id, a.owner, "nile-sso.test"), b: await world.enableSso(b.id, b.owner, "books.test") };
  const member = (await world.call("GET", `/v1/orgs/${a.id}/members`, { token: await world.signIn(a.owner) }))
    .json.find(({ email }) => email === "removed@nile.test");
  assert.equal((await world.call("DELETE", `/v1/orgs/${a.id}/members/${member.id}`, { token: await world.signIn(a.owner) })).status, 204);

  // One key each that can do everything, exchanged for a token with the scopes a row needs.
  const keys = { a: await world.addKey(a, EVERY_SCOPE), b: await world.addKey(b, EVERY_SCOPE) };
  const right = (row) => (scopesOf(row).length ? scopesOf(row) : EVERY_SCOPE);
  tokens = {
    owner: await world.signIn(a.owner, { mfaAge: 60 }),
    accountant: await world.signIn(a.accountant, { mfaAge: 60 }),
    viewer: await world.signIn(a.viewer, { mfaAge: 60 }),
    owner_mfa_11min_old: await world.signIn(a.owner, { mfaAge: 660 }),
    owner_of_other_org: await world.signIn(b.owner, { mfaAge: 60 }),
    sso_session_of_other_org: await world.signInThrough(b.id, "mona@books.test"),
    removed_member: removedToken,
    token_right_scope: (row) => world.tokenFor(keys.a, right(row)),
    token_wrong_scope: (row) => world.tokenFor(keys.a, wrongScopes(row)),
    token_other_org: (row) => world.tokenFor(keys.b, right(row)),
    not_signed_in: undefined,
  };
  // Staff have a cookie and no token, so these two are browsers.
  tokens.staff_not_impersonating = await world.staffBrowser();
  tokens.staff_impersonating_owner = await world.staffBrowser();
  const { json: { user } } = await world.call("GET", "/v1/me", { token: tokens.owner });
  const started = await tokens.staff_impersonating_owner.go("POST", `/internal/admin/orgs/${a.id}/impersonate`, { body: { userId: user.id, reason: "Ticket 42: can't see invoices" } });
  assert.equal(started.status, 200, started.text);
});
after(() => world.close());

// A valid request for each served operation. `target` picks the object in the path.
const requests = {
  getOrg: () => ({}),
  listMembers: () => ({}),
  updateMember: async (org, i) => ({ memberId: org.members.target.id, body: { role: i % 2 ? "viewer" : "accountant" } }),
  removeMember: async (org, i) => ({ memberId: (await world.join(org.id, org.owner, `leaver${i}-${Date.now()}@x.test`, "viewer")).id }),
  createInvite: async (org, i) => ({ body: { email: `new${i}@x.test`, role: "viewer" } }),
  getSso: () => ({}),
  putSso: () => ({ body: samlSettings() }),
  addSsoDomain: async (org, i) => ({ body: { domain: `d${i}.test` } }),
  verifySsoDomain: async (org) => ({ domainId: domains[org === a ? "a" : "b"].id }),
  listCustomers: () => ({}),
  createCustomer: () => ({ body: { name: "New customer" } }),
  getCustomer: async (org) => ({ customerId: (await world.addCustomer(org)).id }),
  updateCustomer: async (org, i) => ({ customerId: (await world.addCustomer(org)).id, body: { name: `Renamed ${i}` } }),
  deleteCustomer: async (org) => ({ customerId: (await world.addCustomer(org)).id }),
  listInvoices: () => ({}),
  createInvoice: async (org) => ({ body: invoiceFields((await world.addCustomer(org)).id) }),
  getInvoice: async (org) => ({ invoiceId: (await world.addInvoice(org)).id }),
  updateInvoice: async (org) => {
    const { id, customerId } = await world.addInvoice(org);
    return { invoiceId: id, body: { ...invoiceFields(customerId), notes: "Changed" } };
  },
  uploadLogo: () => ({ body: PNG }),
  getInvoicePdf: async (org) => {
    const { id } = await world.addInvoice(org);
    await world.issue(id);
    return { invoiceId: id };
  },
  sendInvoice: async (org) => ({ invoiceId: (await world.addInvoice(org, { customerId: (await world.addCustomer(org, { email: "payer@x.test" })).id })).id }),
  voidInvoice: async (org) => ({ invoiceId: (await world.addInvoice(org)).id }),
  createRefund: async (org) => {
    const [{ public_id: paymentId }] = await world.pay((await world.addInvoice(org)).id, "succeeded", 500);
    return { paymentId, body: { amount: 100, reason: "Damaged" }, headers: { "idempotency-key": randomUUID() } };
  },
  createCreditNote: async (org) => {
    const { id } = await world.addInvoice(org);
    await world.issue(id);
    return { invoiceId: id, body: { amount: 100, reason: "Discount" }, headers: { "idempotency-key": randomUUID() } };
  },
  listCreditNotes: () => ({}),
  bulkInvoices: async (org) => ({ body: { action: "void", invoiceIds: [(await world.addInvoice(org)).id] } }),
};
const upload = () => form([["file", "receipt.pdf", pdf()]]);
const attachmentOf = async (org) => {
  const { id } = await world.addInvoice(org);
  const { json } = await world.call("POST", `/v1/orgs/${org.id}/invoices/${id}/attachments`, { token: await world.signIn(org.owner), ...upload() });
  return { attachmentId: json.id };
};
const endpoint = { url: "https://1.1.1.1/hook", events: ["invoice.paid"] };
Object.assign(requests, {
  uploadAttachment: async (org) => ({ invoiceId: (await world.addInvoice(org)).id, ...upload() }),
  getAttachment: attachmentOf,
  deleteAttachment: attachmentOf,
  listWebhookEndpoints: () => ({}),
  createWebhookEndpoint: () => ({ body: endpoint }),
  deleteWebhookEndpoint: async (org) => {
    await world.db.inspect("UPDATE webhook_endpoints SET status = 'deleted'"); // room for one more
    const { json } = await world.call("POST", `/v1/orgs/${org.id}/webhook-endpoints`, { token: await world.signIn(org.owner), body: endpoint });
    return { endpointId: json.id };
  },
  getReminderSettings: () => ({}),
  putReminderSettings: (org, i) => ({ body: { enabled: true, daysAfterDue: [1 + (i % 90)], channels: ["email"] } }),
  sendReminder: async (org) => {
    const { id } = await world.addInvoice(org, { customerId: (await world.addCustomer(org, { email: "payer@x.test" })).id });
    await world.issue(id);
    return { invoiceId: id, body: { channels: ["email"] } };
  },
});
const report = { name: "Overdue", columns: ["invoice_number", "amount_due"] };
const made = async (org, path, body) => (await world.call("POST", `/v1/orgs/${org.id}/${path}`, { token: await world.signIn(org.owner, { mfaAge: 5 }), body })).json;
Object.assign(requests, {
  listAttachments: async (org) => ({ invoiceId: (await world.addInvoice(org)).id }),
  listPayments: () => ({}),
  listReports: () => ({}),
  createReport: () => ({ body: report }),
  updateReport: async (org) => ({ reportId: (await made(org, "reports", report)).id, body: { ...report, name: "Renamed" } }),
  deleteReport: async (org) => ({ reportId: (await made(org, "reports", report)).id }),
  getReportOutput: async (org) => ({ reportId: (await made(org, "reports", report)).id }),
  listApiKeys: () => ({}),
  createApiKey: () => ({ body: { name: "New", scopes: ["invoices:read"] } }),
  revokeApiKey: async (org) => {
    await world.db.inspect("UPDATE api_keys SET created_at = created_at - interval '1 day'"); // room for one more
    return { keyId: (await made(org, "api-keys", { name: "Old", scopes: ["invoices:read"] })).id };
  },
  createExport: () => ({ body: { dataset: "invoices" } }),
  getExport: async (org) => ({ exportId: (await made(org, "exports", { dataset: "invoices" })).id }),
});
Object.assign(requests, { listAuditEvents: () => ({}), getAccount: () => ({}), getReferrals: () => ({}) });
const servedPaths = () => world.app._router.stack.filter((layer) => layer.route).flatMap(({ route }) =>
  Object.keys(route.methods).map((method) => `${method.toUpperCase()} ${route.path.replace(/:(\w+)/g, "{$1}")}`));
const served = () => matrix.filter((row) => servedPaths().includes(`${row.method} ${row.path}`));

function send(row, { body, headers, ...ids }, who, orgId = a.id) {
  const path = row.path.replace(/{(\w+)}/g, (_all, name) => ({ orgId, ...ids })[name]);
  return who?.go ? who.go(row.method, path, { body, headers }) : world.call(row.method, path, { token: who, body, headers });
}

// Everything a refused request might have changed.
const snapshot = async () => JSON.stringify(await Promise.all(
  ["organizations", "memberships", "invites", "sso_configs", "sso_domains", "customers", "invoices", "invoice_line_items", "payments", "invoice_sends", "invoice_pdfs", "refunds", "credit_notes", "idempotency_keys",
    "attachments", "webhook_endpoints", "reminder_settings", "reminders", "reminder_messages", "reports", "report_runs", "exports", "api_keys"]
    .map((table) => world.db.inspect(`SELECT * FROM ${table} ORDER BY 1`))));

function assertCell(res, expected, label) {
  if (expected === "allow") return assert.ok(res.status >= 200 && res.status <= 302, `${label}: ${res.status} ${res.text}`);
  const [status, code] = expected.split(" ");
  assert.equal(res.status, Number(status), `${label}: ${res.text}`);
  if (code) assert.equal(res.json.code, code, label);
}

test("every served operation answers every caller as the matrix says", async () => {
  assert.deepEqual(served().map((row) => row.operation).sort(), Object.keys(requests).sort());
  let cells = 0;
  for (const row of served()) {
    for (const persona of Object.keys(tokens)) {
      const request = await requests[row.operation](a, cells);
      const token = typeof tokens[persona] === "function" ? await tokens[persona](row) : tokens[persona];
      const before = await snapshot();
      const res = await send(row, request, token);
      const expected = row[persona];
      assertCell(res, expected, `${row.operation} as ${persona}`);
      // Rule 3 of the test plan: after a refusal, nothing may have changed.
      if (expected !== "allow") assert.equal(await snapshot(), before, `${row.operation} as ${persona} changed something`);
      cells += 1;
    }
  }
  assert.equal(cells, 50 * 13);
});

test("another organization's ID in the caller's own path is a 404", async () => {
  for (const row of served().filter(({ foreign_id_in_path: cell }) => cell !== "n/a")) {
    const request = await requests[row.operation](b, 1);
    const before = await snapshot();
    assert.equal(row.foreign_id_in_path.split(":")[0], "404");
    assertCell(await send(row, request, await world.signIn(a.owner, { mfaAge: 60 })), "404", `${row.operation}, foreign ID`);
    assert.equal(await snapshot(), before, row.operation);
    // Control: the same ID works for its own organization.
    assertCell(await send(row, request, await world.signIn(b.owner, { mfaAge: 60 }), b.id), "allow", `${row.operation}, control`);
  }
});

test("another organization's ID in the body is refused", async () => {
  const rows = served().filter(({ foreign_id_in_body: cell }) => cell !== "n/a");
  const own = await world.addInvoice(a);
  const foreign = await world.addInvoice(b);
  const cases = {
    "updateMember refused: keepApiKeyIds": [400, { memberId: a.members.accountant.id, body: { role: "viewer", keepApiKeyIds: [b.members.viewer.id] } }],
    "createInvoice refused: customerId": [400, { body: invoiceFields(foreign.customerId) }],
    "updateInvoice refused: customerId": [400, { invoiceId: own.id, body: invoiceFields(foreign.customerId) }],
    "bulkInvoices not_found for each: invoiceIds": [200, { body: { action: "void", invoiceIds: [foreign.id] } }],
  };
  assert.deepEqual(rows.map((row) => `${row.operation} ${row.foreign_id_in_body}`).sort(), Object.keys(cases).sort());
  const before = await snapshot();
  for (const row of rows) {
    const [status, request] = cases[`${row.operation} ${row.foreign_id_in_body}`];
    const res = await send(row, request, await world.signIn(a.owner, { mfaAge: 60 }));
    assert.equal(res.status, status, row.operation);
    if (status === 200) assert.deepEqual(res.json, { results: [{ invoiceId: foreign.id, outcome: "not_found" }] });
    assert.equal(await snapshot(), before, row.operation);
  }
});

test("an organization that doesn't exist looks like one the caller isn't in", async () => {
  const token = await world.signIn(b.owner);
  const answers = await Promise.all([a.id, "00000000-0000-4000-8000-000000000000", "1", "' OR 1=1"]
    .map((id) => world.call("GET", `/v1/orgs/${encodeURIComponent(id)}`, { token })));
  for (const { status, json } of answers) assert.deepEqual([status, json.code, json.message], [404, "not_found", "Not found."]);
});

test("refusals are logged with the person and the operation (SC-ORG-3.1)", async () => {
  world.logs.length = 0;
  await world.call("GET", `/v1/orgs/${a.id}/sso`, { token: await world.signIn(a.viewer) });
  const [entry] = world.logs.filter(({ event }) => event === "authz.refused");
  assert.equal(entry.operation, "getSso");
  assert.equal(entry.userId, a.members.viewer.user.id);
});

// Whatever it is, and whether or not anyone thought of staff when it was written.
test("no operation that changes something is open to staff who view as a member (SC-ADM-2.1)", () => {
  const session = { view: {}, mfa: true, signedInAt: Date.now() / 1000 };
  for (const { operation, method, staff_impersonating_owner: expected } of matrix) {
    const answer = decide({ operation, role: "owner", session });
    assert.equal(answer, expected === "allow" ? "allow" : "not_found", operation);
    if (method !== "GET") assert.equal(answer, "not_found", operation);
  }
});
