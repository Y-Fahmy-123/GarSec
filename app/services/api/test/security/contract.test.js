// The API serves what the contract says, and new code stays on the paved roads.
// TC-X.15 (route list), TC-X.4, TC-X.6, plus static checks for CLAUDE.md rule 1.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import { parse } from "yaml";
import { createApp } from "../../src/app.js";
import { headers, parameters, schemas } from "../../src/contract.js";
import { pdf } from "../support/images.js";
import { form, startWorld } from "../support/world.js";

const contract = parse(await readFile(new URL("../../../../../api/openapi.yaml", import.meta.url), "utf8"));

test("every served route is in the contract, with roles and a rate-limit class", () => {
  const operational = ["get /", "get /healthz"]; // probes, not part of the product API
  const served = createApp()._router.stack.filter((layer) => layer.route)
    .flatMap(({ route }) => Object.keys(route.methods).map((method) => `${method} ${route.path}`))
    .filter((route) => !operational.includes(route)).map((route) => route.replace(/:(\w+)/g, "{$1}"));
  assert.ok(served.length > 0);
  for (const route of served) {
    const [method, path] = route.split(" ");
    const operation = contract.paths[path]?.[method];
    assert.ok(operation, `${route} is not in api/openapi.yaml`);
    assert.ok(operation["x-roles"]?.length && operation["x-rate-limit-class"], `${route} lacks x-roles or a rate class`);
  }
});

test("no served route takes a password (ADR-005)", () => {
  assert.equal(contract.paths["/v1/auth/login"], undefined);
  assert.deepEqual(Object.keys(schemas).filter((name) => "password" in (schemas[name].properties ?? {})), []);
});

test("request schemas match the contract", () => {
  for (const [name, schema] of Object.entries(schemas)) assert.deepEqual(schema, contract.components.schemas[name], name);
});

test("query parameters match the contract", () => {
  for (const [key, { name, schema }] of Object.entries(parameters)) {
    const declared = contract.components.parameters[key];
    assert.deepEqual([name, schema, "query"], [declared.name, declared.schema, declared.in], key);
  }
  for (const [key, { name, schema }] of Object.entries(headers)) {
    const declared = contract.components.parameters[key];
    assert.deepEqual([name, schema, "header", true], [declared.name, declared.schema, declared.in, declared.required], key);
  }
});

// TC-X.6. Every schema here lists all it may return.
// Where one can take several shapes, the fields of all of them count.
function resolve(schema) {
  if (schema.$ref) return resolve(contract.components.schemas[schema.$ref.split("/").at(-1)]);
  const parts = [...(schema.allOf ?? []), ...(schema.oneOf ?? [])].map(resolve);
  if (parts.length === 0) return schema;
  return { ...schema, properties: Object.assign({}, schema.properties, ...parts.map((part) => part.properties)) };
}
function assertWithin(value, declared, where) {
  const schema = resolve(declared);
  if (Array.isArray(value)) return value.forEach((item, i) => assertWithin(item, schema.items, `${where}[${i}]`));
  if (value === null || typeof value !== "object") return undefined;
  return Object.entries(value).forEach(([key, inner]) => {
    assert.ok(schema.properties && key in schema.properties, `${where}.${key} isn't in the contract`);
    assertWithin(inner, schema.properties[key], `${where}.${key}`);
  });
}

test("answers hold only fields in the contract", async () => {
  const world = await startWorld();
  try {
    const { a } = await world.populate();
    await world.enableSso(a.id, a.owner, "nile.test");
    const token = await world.signIn(a.owner, { mfaAge: 5 });
    const org = `/v1/orgs/${a.id}`;
    const customer = await world.addCustomer(a, { email: "c@c.test", phone: "+201234567890", address: "1 Nile St", taxId: "EG-1" });
    const invoice = await world.addInvoice(a, { customerId: customer.id, notes: "Thanks" });
    const { customerId, dueDate, notes, lineItems } = invoice;
    const write = { customerId, dueDate, notes, lineItems };
    const customers = "/v1/orgs/{orgId}/customers";
    const invoices = "/v1/orgs/{orgId}/invoices";
    const { payToken } = await world.deliver((await world.addInvoice(a)).id);
    const credited = (await world.addInvoice(a)).id;
    await world.issue(credited);
    const [{ public_id: paymentId }] = await world.pay(credited, "succeeded", 500);
    const { json: domain } = await world.call("POST", `${org}/sso/domains`, { token, body: { domain: "two.test" } });
    const calls = [
      ["get", "/v1/me", "/v1/me"], ["get", "/v1/orgs/{orgId}", org], ["get", "/v1/orgs/{orgId}/members", `${org}/members`],
      ["get", "/v1/orgs/{orgId}/sso", `${org}/sso`],
      ["post", "/v1/orgs/{orgId}/invites", `${org}/invites`, { email: "x@x.test", role: "viewer" }],
      ["patch", "/v1/orgs/{orgId}/members/{memberId}", `${org}/members/${a.members.viewer.id}`, { role: "accountant" }],
      ["post", "/v1/orgs/{orgId}/sso/domains", `${org}/sso/domains`, { domain: "three.test" }],
      ["post", "/v1/orgs/{orgId}/sso/domains/{domainId}/verify", `${org}/sso/domains/${domain.id}/verify`],
      ["get", customers, `${org}/customers`], ["post", customers, `${org}/customers`, { name: "X" }],
      ["get", `${customers}/{customerId}`, `${org}/customers/${customerId}`],
      ["patch", `${customers}/{customerId}`, `${org}/customers/${customerId}`, { name: "Y" }],
      ["get", invoices, `${org}/invoices?expand=customer,createdBy`], ["post", invoices, `${org}/invoices`, write],
      ["get", `${invoices}/{invoiceId}`, `${org}/invoices/${invoice.id}`],
      ["get", `${invoices}/{invoiceId}`, `${org}/invoices/${invoice.id}?expand=customer,createdBy`],
      ["patch", `${invoices}/{invoiceId}`, `${org}/invoices/${invoice.id}`, write],
      ["post", `${invoices}/{invoiceId}/send`, `${org}/invoices/${invoice.id}/send`],
      ["get", "/v1/pay/{payToken}", `/v1/pay/${payToken}`], ["post", "/v1/pay/{payToken}/checkout", `/v1/pay/${payToken}/checkout`],
      ["post", `${invoices}/{invoiceId}/void`, `${org}/invoices/${invoice.id}/void`],
      ["post", `${invoices}/bulk`, `${org}/invoices/bulk`, { action: "void", invoiceIds: [invoice.id] }],
      ["post", "/v1/orgs/{orgId}/payments/{paymentId}/refunds", `${org}/payments/${paymentId}/refunds`, { amount: 1, reason: "Damaged" }],
      ["post", `${invoices}/{invoiceId}/credit-notes`, `${org}/invoices/${credited}/credit-notes`, { amount: 1, reason: "Discount" }],
      ["get", "/v1/orgs/{orgId}/credit-notes", `${org}/credit-notes`],
      ["post", `${invoices}/{invoiceId}/attachments`, `${org}/invoices/${credited}/attachments`, form([["file", "receipt.pdf", pdf()]])],
      ["post", "/v1/orgs/{orgId}/webhook-endpoints", `${org}/webhook-endpoints`, { url: "https://1.1.1.1/hook", events: ["invoice.paid"] }],
      ["get", "/v1/orgs/{orgId}/webhook-endpoints", `${org}/webhook-endpoints`],
      ["put", "/v1/orgs/{orgId}/reminder-settings", `${org}/reminder-settings`, { enabled: true, daysAfterDue: [3], channels: ["email"] }],
      ["get", "/v1/orgs/{orgId}/reminder-settings", `${org}/reminder-settings`],
      ["get", `${invoices}/{invoiceId}/attachments`, `${org}/invoices/${credited}/attachments`],
      ["get", "/v1/orgs/{orgId}/payments", `${org}/payments`],
      ["post", "/v1/orgs/{orgId}/reports", `${org}/reports`, { name: "Late", columns: ["status"], filters: { status: ["sent"], dueFrom: "2027-01-01" } }],
      ["get", "/v1/orgs/{orgId}/reports", `${org}/reports`],
      ["post", "/v1/orgs/{orgId}/api-keys", `${org}/api-keys`, { name: "Key", scopes: ["invoices:read"], expiresInDays: 1 }],
      ["get", "/v1/orgs/{orgId}/api-keys", `${org}/api-keys`],
      ["post", "/v1/orgs/{orgId}/exports", `${org}/exports`, { dataset: "customers" }],
      ["get", "/v1/orgs/{orgId}/account", `${org}/account`], ["get", "/v1/orgs/{orgId}/referrals", `${org}/referrals`],
    ];
    for (const [i, [method, path, url, body]] of calls.entries()) {
      const sent = body?.headers ? body : { body }; // a form brings its own
      const { status, json } = await world.call(method.toUpperCase(), url, { token, ...sent, headers: { "idempotency-key": `contract-test-${i}-key`, ...sent.headers } });
      const response = contract.paths[path][method].responses[status];
      assert.ok(response?.content, `${method} ${path} -> ${status}`);
      assertWithin(json, response.content["application/json"].schema, path);
    }
    const staff = await world.staffBrowser();
    const admin = "/internal/admin/orgs/{orgId}";
    const { json: { users: [user] } } = await staff.go("GET", `/internal/admin/orgs/${a.id}`);
    for (const [method, path, url, body] of [
      ["get", "/internal/admin/orgs", "/internal/admin/orgs?q=nile"], ["get", admin, `/internal/admin/orgs/${a.id}`], ["get", "/internal/admin/jobs", "/internal/admin/jobs"],
      ["post", `${admin}/impersonate`, `/internal/admin/orgs/${a.id}/impersonate`, { userId: user.id, reason: "Ticket 42: a look" }],
      ["get", "/v1/orgs/{orgId}/audit-events", `${org}/audit-events`],
    ]) {
      const { status, json } = await staff.go(method.toUpperCase(), url, { body });
      assert.equal(status, 200, path);
      assert.ok(!Array.isArray(json) || json.length > 0, path);
      assertWithin(json, contract.paths[path][method].responses[200].content["application/json"].schema, path);
    }
  } finally {
    await world.close();
  }
});

test("raw SQL, raw HTTP and role checks stay in their own folders", async () => {
  const src = new URL("../../src/", import.meta.url);
  const rules = [
    [/from "pg"|\.query\(/, /^db\//],
    [/\bfetch\(|from "(?:undici|axios|(?:node:)?https?)"/, /^http\//],
    [/from "@redis\//, /^(ratelimit|jobs)\//],
    [/from "nodemailer/, /^mail\//],
    [/\broles?\b[\w.]*\s*[!=]==|[!=]==\s*["'](?:owner|accountant|viewer)["']/i, /^auth\/policy\.js$/],
  ];
  const files = (await readdir(src, { recursive: true })).map((f) => f.replaceAll("\\", "/")).filter((f) => f.endsWith(".js") && !f.endsWith(".test.js"));
  for (const file of files) {
    const code = await readFile(new URL(file, src), "utf8");
    for (const [pattern, home] of rules) if (!home.test(file)) assert.doesNotMatch(code, pattern, file);
  }
});
