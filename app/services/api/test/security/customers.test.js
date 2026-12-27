// Customers. TC-CUS-1.1, TC-CUS-1.2, TC-X.4, TC-X.5 (T-TEN-15, T-TEN-38, T-TEN-39).
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { startWorld } from "../support/world.js";

let world, a, b, token;
before(async () => {
  world = await startWorld();
  ({ a, b } = await world.populate());
  token = await world.signIn(a.accountant);
});
after(() => world.close());

const full = { name: "Salma's Bakery", email: "salma@bakery.test", phone: "+201000000001", address: "7 Tahrir Sq", taxId: "EG-778" };
const call = (method, path = "", options = {}) => world.call(method, `/v1/orgs/${a.id}/customers${path}`, { token, ...options });
const rowOf = async (id) => (await world.db.inspect("SELECT * FROM customers WHERE public_id = $1", [id]))[0];

test("create, read, change and list", async () => {
  const created = await call("POST", "", { body: full });
  assert.equal(created.status, 201);
  const { id, createdAt, ...rest } = created.json;
  assert.deepEqual(rest, { ...full, creditBalance: 0 });
  assert.ok(!Number.isNaN(Date.parse(createdAt)));
  assert.deepEqual((await call("GET", `/${id}`)).json, created.json);
  const changed = await call("PATCH", `/${id}`, { body: { name: "Salma's", email: "new@bakery.test" } });
  assert.deepEqual(changed.json, { ...created.json, name: "Salma's", email: "new@bakery.test" }); // the rest stays
  assert.ok((await call("GET")).json.some((customer) => customer.id === id));
  const event = world.logs.find((entry) => entry.event === "customer.updated" && entry.target === id);
  assert.equal(event.actor, a.members.accountant.user.id);
  assert.ok(!JSON.stringify(world.logs).includes("new@bakery.test"));
});

test("viewers get 404 on every write, and nothing changes (SC-CUS-1.1)", async () => {
  const { id } = await world.addCustomer(a, full);
  const before = await rowOf(id);
  const viewer = await world.signIn(a.viewer);
  for (const [method, path, body] of [["POST", "", full], ["PATCH", `/${id}`, { name: "x", email: "thief@x.test" }], ["DELETE", `/${id}`]]) {
    const { status, json } = await call(method, path, { token: viewer, body });
    assert.deepEqual([status, json.code], [404, "not_found"], method);
  }
  assert.equal((await call("DELETE", `/${id}`)).status, 404); // accountants can't delete either
  assert.deepEqual(await rowOf(id), before);
});

test("unknown, server-set and malformed fields are refused (SC-X.4)", async () => {
  const { id } = await world.addCustomer(a, full);
  const before = await rowOf(id);
  for (const extra of [
    { id: b.id }, { creditBalance: 500 }, { credit_balance: 500 }, { organizationId: b.id }, { orgId: b.id }, { createdAt: "2020-01-01T00:00:00Z" },
    { nickname: "x" }, { name: "" }, { name: "x".repeat(201) }, { name: "a\0b" }, { email: "nope" }, { email: null }, { phone: "0100" },
    { address: "x".repeat(501) }, { taxId: 5 },
  ]) {
    for (const [method, path] of [["POST", ""], ["PATCH", `/${id}`]]) {
      const { status, json } = await call(method, path, { body: { ...full, ...extra } });
      assert.deepEqual([status, json.code], [400, "bad_request"], `${method} ${JSON.stringify(extra).slice(0, 60)}`);
    }
  }
  assert.equal((await call("POST", "", { body: { email: "x@x.test" } })).status, 400); // no name
  assert.deepEqual(await rowOf(id), before);
});

test("SQL in a field or in the search is only text (SC-X.5)", async () => {
  const name = `Robert'); DROP TABLE customers;-- "$1" \\ %_`;
  const { id } = await world.addCustomer(a, { name });
  assert.equal((await call("GET", `/${id}`)).json.name, name);
  const search = async (q) => (await call("GET", `?q=${encodeURIComponent(q)}`)).json.map((customer) => customer.id);
  assert.deepEqual(await search("robert'); drop"), [id]);
  assert.deepEqual(await search("' OR 1=1 --"), []);
  assert.deepEqual(await search("%_"), [id]); // not a wildcard
});

test("search and pages stay inside the organization", async () => {
  await world.addCustomer(b, { name: "Paged of B" });
  const ids = [];
  for (let i = 0; i < 5; i += 1) ids.push((await world.addCustomer(a, { name: `Paged ${i}` })).id);
  const seen = [];
  for (let cursor = ""; ;) {
    const { json } = await call("GET", `?q=paged&limit=2${cursor}`);
    if (json.length === 0) break;
    assert.ok(json.length <= 2);
    seen.push(...json.map((customer) => customer.id));
    cursor = `&cursor=${seen.at(-1)}`;
  }
  assert.deepEqual(seen, ids);
  const foreign = await world.addCustomer(b);
  for (const query of [
    "limit=0", "limit=101", "limit=1.5", "limit=abc", "limit=1&limit=2", "cursor=1", `cursor=${foreign.id}`,
    `q=${"x".repeat(101)}`, "q=%00", "q[a]=b", "orgId=1", "sort=name",
  ]) assert.equal((await call("GET", `?${query}`)).status, 400, query);
});

test("deleting a customer leaves only the name and tax ID, on issued invoices (SC-CUS-1.2)", async () => {
  const person = { name: "Omar Zaki", email: "omar@private.test", phone: "+201555555555", address: "12 Secret Lane", taxId: "TAX-OMAR" };
  const customer = await world.addCustomer(a, person);
  const other = await world.addInvoice(a);
  const add = () => world.addInvoice(a, { customerId: customer.id });
  const [draft, voidedDraft, sent, paid, voidedAfterSending] = [await add(), await add(), await add(), await add(), await add()];
  await world.issue(sent.id);
  await world.issue(paid.id, "paid");
  await world.issue(voidedAfterSending.id, "void");
  await call("POST", "", { body: { name: "unrelated" } });
  assert.equal((await world.call("POST", `/v1/orgs/${a.id}/invoices/${voidedDraft.id}/void`, { token })).status, 200);

  const owner = await world.signIn(a.owner);
  assert.equal((await call("DELETE", `/${customer.id}`, { token: owner })).status, 204);
  assert.equal((await call("GET", `/${customer.id}`)).status, 404);
  assert.equal((await call("DELETE", `/${customer.id}`, { token: owner })).status, 404);

  // Every column of every table.
  const tables = await world.db.inspect("SELECT relname FROM pg_class WHERE relkind = 'r' AND relnamespace = 'public'::regnamespace");
  const found = [];
  for (const { relname } of tables) {
    for (const row of await world.db.inspect(`SELECT * FROM ${relname}`)) {
      for (const [column, value] of Object.entries(row)) {
        for (const [field, secret] of [...Object.entries(person), ["id", customer.id]]) {
          if (String(value).includes(secret)) found.push(`${relname}.${column}: ${field} on ${row.public_id}`);
        }
      }
    }
  }
  assert.deepEqual(found.sort(), [sent, paid, voidedAfterSending].flatMap(({ id }) =>
    [`invoices.customer_name: name on ${id}`, `invoices.customer_tax_id: taxId on ${id}`]).sort());
  assert.ok(!JSON.stringify(world.logs).includes(person.email));

  const read = async ({ id }) => (await world.call("GET", `/v1/orgs/${a.id}/invoices/${id}?expand=customer`, { token })).json;
  assert.deepEqual((await read(sent)).customer, { name: person.name, taxId: person.taxId });
  assert.equal((await read(draft)).customer, null);
  assert.equal((await read(sent)).customerId, undefined);
  assert.equal((await read(other)).customer.id, other.customerId); // control: other invoices keep theirs
});
