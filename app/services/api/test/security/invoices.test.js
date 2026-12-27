// Invoices. TC-INV-1.1, 1.2, 3.1, 3.2, 4.1 and 5.1, TC-X.4 to X.6
// (T-MON-20, T-MON-26, T-MON-28, T-TEN-15, T-TEN-17, T-TEN-18, T-TEN-21).
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { invoiceFields, memoryStore, startWorld } from "../support/world.js";

const TAX_RATE = 1_400; // 14%
let world, a, b, token, customer;
before(async () => {
  world = await startWorld({ taxRate: TAX_RATE });
  ({ a, b } = await world.populate());
  token = await world.signIn(a.accountant);
  customer = await world.addCustomer(a, { name: "Alef Books", email: "alef@books.test", taxId: "EG-1" });
});
after(() => world.close());

const call = (method, path = "", options = {}) => world.call(method, `/v1/orgs/${a.id}/invoices${path}`, { token, ...options });
const add = (fields) => world.addInvoice(a, { customerId: customer.id, ...fields });
const stored = async (id) => JSON.stringify([
  await world.db.inspect("SELECT * FROM invoices WHERE public_id = $1", [id]),
  await world.db.inspect("SELECT l.* FROM invoice_line_items l JOIN invoices i ON i.id = l.invoice_id WHERE i.public_id = $1 ORDER BY l.id", [id])]);
const total = async () => Number((await world.db.inspect("SELECT count(*) AS n FROM invoices"))[0].n);

test("the server sets the number, status, totals and tax", async () => {
  const lineItems = [{ description: "Design", quantity: 3, unitAmount: 3333 }, { description: "Free", quantity: 1, unitAmount: 0 }];
  const { status, json } = await call("POST", "", { body: { ...invoiceFields(customer.id), lineItems, notes: "Thanks" } });
  assert.equal(status, 201);
  const { id, number, createdAt, ...rest } = json;
  assert.match(number, /^INV-\d{6}$/);
  assert.ok(createdAt);
  assert.deepEqual(rest, {
    customerId: customer.id, createdBy: a.members.accountant.user.id, status: "draft", currency: "USD", subtotal: 9999, tax: 1400, total: 11399,
    amountPaid: 0, amountCredited: 0, amountDue: 11399, dueDate: "2027-01-31", notes: "Thanks", lineItems,
  });
  assert.deepEqual((await call("GET", `/${id}`)).json, json);
});

test("numbers count up inside one organization", async () => {
  const sequence = async (org, options) => Number((await world.addInvoice(org, options)).number.slice(4));
  const first = await sequence(a);
  await sequence(b);
  assert.equal(await sequence(a), first + 1);
  const made = await Promise.all([add(), add(), add()]);
  assert.equal(new Set(made.map(({ number }) => number)).size, 3);
});

test("negative, fractional, huge and non-numeric amounts are refused (SC-INV-1.1)", async () => {
  const { id } = await add();
  const [before, count] = [await stored(id), await total()];
  const item = { description: "x", quantity: 1, unitAmount: 1 };
  const bad = [
    { unitAmount: -1 }, { unitAmount: 0.5 }, { unitAmount: 100_000_000_001 }, { unitAmount: 1e300 }, { unitAmount: "100" }, { unitAmount: null },
    { quantity: 0 }, { quantity: -1 }, { quantity: 1.5 }, { quantity: 1_000_001 }, { quantity: "1" }, { description: "" }, { total: 5 },
    { quantity: 2, unitAmount: 100_000_000_000 }, { quantity: 1_000_000, unitAmount: 100_000_000_000 }, // allowed alone, too much together
    { unitAmount: 100_000_000_000 }, // too much with tax
  ].map((change) => [{ ...item, ...change }]);
  bad.push([], Array.from({ length: 201 }, () => item));
  for (const lineItems of bad) {
    for (const [method, path] of [["POST", ""], ["PATCH", `/${id}`]]) {
      const res = await call(method, path, { body: { ...invoiceFields(customer.id), lineItems } });
      assert.equal(res.status, 400, `${method} ${JSON.stringify(lineItems[0])}`);
    }
  }
  const overflow = JSON.stringify(invoiceFields(customer.id)).replace("1250", "1e999");
  assert.equal((await call("POST", "", { body: overflow })).status, 400);
  assert.equal(await stored(id), before);
  assert.equal(await total(), count);
});

test("only the fields of InvoiceWrite are accepted (SC-INV-1.2)", async () => {
  const { id } = await add();
  const [before, count] = [await stored(id), await total()];
  for (const extra of [
    { status: "paid" }, { amountPaid: 2500 }, { amount_paid: 2500 }, { amountCredited: 1 }, { amountDue: 0 }, { subtotal: 1 }, { tax: 0 }, { total: 1 },
    { number: "INV-1" }, { id: b.id }, { orgId: b.id }, { organizationId: 2 }, { createdBy: b.members.viewer.user.id }, { currency: "EUR" },
    { paidAt: "2027-01-01" }, { issuedAt: "2027-01-01" }, { dueDate: "2027-02-30" }, { dueDate: "0000-01-01" }, { dueDate: "tomorrow" },
    { notes: "a\0b" }, { notes: "x".repeat(2001) }, { customerId: "1" },
  ]) {
    for (const [method, path] of [["POST", ""], ["PATCH", `/${id}`]]) {
      const res = await call(method, path, { body: { ...invoiceFields(customer.id), ...extra } });
      assert.deepEqual([res.status, res.json.code], [400, "bad_request"], `${method} ${JSON.stringify(extra).slice(0, 60)}`);
    }
  }
  // JSON.stringify would drop __proto__, so it's sent as text.
  const polluted = `{"__proto__":{"status":"paid"},${JSON.stringify(invoiceFields(customer.id)).slice(1)}`;
  assert.equal((await call("POST", "", { body: polluted })).status, 400);
  assert.equal(await stored(id), before);
  assert.equal(await total(), count);
});

test("the largest invoice the contract allows is accepted", async () => {
  const lineItems = Array.from({ length: 200 }, () => ({ description: "ق".repeat(300), quantity: 1, unitAmount: 1 }));
  const res = await call("POST", "", { body: { ...invoiceFields(customer.id), lineItems, notes: "ن".repeat(2000) } });
  assert.equal(res.status, 201);
  assert.equal(res.json.lineItems.length, 200);
  assert.equal((await call("POST", "", { body: "x".repeat(1024 * 1024 + 1) })).status, 400);
});

test("a draft can be changed, and its totals follow; anything else is a 409", async () => {
  const { id, number } = await add({ notes: "Keep me" });
  const body = { ...invoiceFields(customer.id), dueDate: "2027-03-01", lineItems: [{ description: "New", quantity: 1, unitAmount: 100 }] };
  const { status, json } = await call("PATCH", `/${id}`, { body });
  assert.equal(status, 200);
  assert.deepEqual([json.number, json.subtotal, json.tax, json.total, json.dueDate, json.notes, json.lineItems],
    [number, 100, 14, 114, "2027-03-01", "Keep me", body.lineItems]);
  for (const state of ["sent", "partially_paid", "paid", "void"]) {
    await world.issue(id, state);
    const before = await stored(id);
    const res = await call("PATCH", `/${id}`, { body });
    assert.deepEqual([res.status, res.json.code], [409, "invoice_not_draft"], state);
    assert.equal(await stored(id), before);
  }
});

test("sort takes only the contract's values, and each one sorts (SC-INV-3.1)", async () => {
  const search = "Sorted Ltd";
  const { id: customerId } = await world.addCustomer(a, { name: search });
  const made = [];
  for (const [dueDate, unitAmount] of [["2027-05-02", 300], ["2027-05-01", 100], ["2027-05-03", 100], ["2027-05-01", 200]]) {
    made.push(await add({ customerId, dueDate, lineItems: [{ description: "x", quantity: 1, unitAmount }] }));
  }
  const list = async (query) => (await call("GET", `?q=${encodeURIComponent(search)}&${query}`)).json;
  const values = { dueDate: ({ dueDate }) => dueDate, total: (invoice) => invoice.total, createdAt: (invoice) => made.findIndex(({ id }) => id === invoice.id) };
  for (const [name, valueOf] of Object.entries(values)) {
    for (const sign of ["", "-"]) {
      const all = await list(`sort=${sign}${name}`);
      assert.equal(all.length, 4);
      const got = all.map(valueOf);
      const expected = [...got].sort((x, y) => (x < y ? -1 : Number(x > y)));
      assert.deepEqual(got, sign ? expected.reverse() : expected, `${sign}${name}`);
      // Page by page gives the same list, with equal values neither lost nor repeated.
      const paged = [];
      for (let page = await list(`sort=${sign}${name}&limit=1`); page.length > 0;) {
        paged.push(page[0].id);
        page = await list(`sort=${sign}${name}&limit=1&cursor=${page[0].id}`);
      }
      assert.deepEqual(paged, all.map(({ id }) => id), `${sign}${name}, paged`);
    }
  }
  for (const sort of ["id", "customer_id", "due_date", "DUEDATE", "dueDate;DROP TABLE invoices", "(SELECT 1)", "constructor", "__proto__", "dueDate,total", ""]) {
    assert.equal((await call("GET", `?sort=${encodeURIComponent(sort)}`)).status, 400, sort);
  }
  assert.equal((await call("GET", "?sort=total&sort=dueDate")).status, 400);
});

test("the repository refuses an unknown sort by itself", async () => {
  const { memberships: [context] } = await world.db.database.resolveCaller(world.keycloak.users.get(a.owner).subject);
  for (const sort of ["i.id; DROP TABLE invoices", "constructor", "toString"]) {
    await assert.rejects(world.db.database.withOrganization(context, ({ invoices }) => invoices.list({ sort, limit: 1 })), TypeError);
  }
});

test("search and status filter inside the organization, and SQL is only text", async () => {
  const { id: customerId } = await world.addCustomer(a, { name: "Findable O'Neil" });
  const [one, two] = [await add({ customerId }), await add({ customerId })];
  const { id: foreignCustomer } = await world.addCustomer(b, { name: "Findable O'Neil" });
  const foreign = await world.addInvoice(b, { customerId: foreignCustomer });
  await world.issue(two.id);
  const list = async (query) => (await call("GET", `?${query}`)).json.map(({ id }) => id);
  assert.deepEqual((await list(`q=${encodeURIComponent("findable o'n")}`)).sort(), [one.id, two.id].sort());
  assert.deepEqual(await list("q=findable&status=sent"), [two.id]);
  assert.deepEqual(await list(`q=${one.number}`), [one.id]);
  assert.deepEqual(await list(`q=${encodeURIComponent("' OR '1'='1")}`), []);
  for (const query of ["status=overdue", "status=draft&status=sent", "limit=101", `cursor=${foreign.id}`, "customerId=1", "status[]=draft"]) {
    assert.equal((await call("GET", `?${query}`)).status, 400, query);
  }
  await Promise.all(Array.from({ length: 26 }, () => add()));
  assert.equal((await call("GET")).json.length, 25); // the default page
});

test("expand returns only public fields (SC-INV-3.2)", async () => {
  const { id } = await add();
  const viewer = await world.signIn(a.viewer);
  const creator = (await world.db.inspect("SELECT u.* FROM users u JOIN invoices i ON i.created_by = u.id WHERE i.public_id = $1", [id]))[0];
  const pick = (json) => (Array.isArray(json) ? json.find((invoice) => invoice.id === id) : json);
  for (const path of [`/${id}?`, "?limit=100&"]) {
    const plain = pick((await call("GET", path.slice(0, -1), { token: viewer })).json);
    assert.equal(plain.customer, undefined);
    assert.equal(plain.createdBy, creator.public_id);
    const { text, json } = await call("GET", `${path}expand=customer,createdBy`, { token: viewer });
    const expanded = pick(json);
    assert.deepEqual(expanded.createdBy, { id: creator.public_id, displayName: creator.display_name });
    assert.deepEqual(expanded.customer, customer);
    assert.ok(!text.includes(creator.email) && !text.includes(creator.keycloak_subject));
  }
  for (const expand of ["*", "organization", "createdBy.email", "customer,createdBy,customer", "", "constructor"]) {
    assert.equal((await call("GET", `/${id}?expand=${expand}`)).status, 400, expand);
  }
});

test("bulk checks each ID, wherever another organization's is (SC-INV-4.1)", async () => {
  const foreign = [await world.addInvoice(b), await world.addInvoice(b), await world.addInvoice(b)].map(({ id }) => id);
  const own = [await add(), await add(), await add()].map(({ id }) => id);
  await world.pay(own[1]);
  const missing = "00000000-0000-4000-8000-000000000000";
  const before = await Promise.all([...foreign, own[1]].map(stored));
  const invoiceIds = [foreign[0], own[0], foreign[1], own[1], missing, own[2], foreign[2]];
  // Mona is an accountant in both, but the request is for one.
  for (const session of [await world.signIn("mona@books.test"), token]) {
    const { status, json } = await call("POST", "/bulk", { token: session, body: { action: "void", invoiceIds } });
    assert.equal(status, 200);
    assert.deepEqual(json.results.map(({ invoiceId }) => invoiceId), invoiceIds);
    const mine = session === token ? "rejected" : "done"; // the second time they're void already
    assert.deepEqual(json.results.map(({ outcome }) => outcome), ["not_found", mine, "not_found", "rejected", "not_found", mine, "not_found"]);
  }
  assert.deepEqual(await Promise.all([...foreign, own[1]].map(stored)), before);
  for (const id of [own[0], own[2]]) assert.equal((await call("GET", `/${id}`)).json.status, "void");
});

test("bulk takes 1 to 100 different IDs and known actions; what isn't built does nothing", async () => {
  const { id } = await add();
  const foreign = await world.addInvoice(b);
  const before = await stored(id);
  const ids = (count) => Array.from({ length: count }, (_, i) => `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`);
  for (const body of [
    { action: "void", invoiceIds: [] }, { action: "void", invoiceIds: ids(101) }, { action: "void", invoiceIds: [id, id] },
    { action: "delete", invoiceIds: [id] }, { action: "void", invoiceIds: ["1"] }, { action: "void", invoiceIds: [id], orgId: b.id }, { invoiceIds: [id] },
  ]) assert.equal((await call("POST", "/bulk", { body })).status, 400);
  assert.equal((await call("POST", "/bulk", { body: { action: "void", invoiceIds: ids(100) } })).json.results.length, 100);
  for (const action of ["send", "remind"]) {
    const { json } = await call("POST", "/bulk", { body: { action, invoiceIds: [id, foreign.id] } });
    assert.deepEqual(json.results.map(({ outcome }) => outcome), ["rejected", "not_found"]);
  }
  assert.equal(await stored(id), before);
});

test("an invoice that received money can't be voided (SC-INV-5.1)", async () => {
  for (const [payment, amount] of [["succeeded", 2850], ["succeeded", 1], ["refunded", 2850], ["partially_refunded", 2850]]) {
    const { id } = await add();
    await world.issue(id); // still "sent": the payment itself is what counts
    await world.pay(id, payment, amount);
    const before = await stored(id);
    const res = await call("POST", `/${id}/void`);
    assert.deepEqual([res.status, res.json.code], [409, "invoice_not_voidable"], payment);
    assert.equal(await stored(id), before);
  }
  for (const state of ["partially_paid", "paid"]) { // and the status counts without one
    const { id } = await add();
    await world.issue(id, state);
    assert.equal((await call("POST", `/${id}/void`)).status, 409, state);
  }
});

test("a failed or abandoned payment doesn't trap an invoice (SC-INV-5.1)", async () => {
  for (const payment of ["pending", "failed"]) {
    const { id } = await add();
    await world.issue(id);
    await world.pay(id, payment, 2850);
    assert.equal((await call("POST", `/${id}/void`)).json.status, "void", payment);
  }
});

test("drafts and sent invoices without payments can be voided, once", async () => {
  const [draft, sent] = [await add(), await add()];
  await world.issue(sent.id);
  await world.pay((await add()).id); // another invoice's payment doesn't matter
  for (const { id } of [draft, sent]) {
    const { status, json } = await call("POST", `/${id}/void`);
    assert.deepEqual([status, json.status, json.amountDue], [200, "void", 0]);
    assert.equal((await call("POST", `/${id}/void`)).status, 409);
  }
  assert.ok(world.logs.some(({ event, target }) => event === "invoice.voided" && target === sent.id));
});

test("voiding, bulk actions and deleting customers share the organization's sensitive limit", async () => {
  const limited = await startWorld({ rateLimitStore: memoryStore() });
  try {
    const { json: org } = await limited.signUp({ organizationName: "Busy", email: "busy@x.test" });
    const session = await limited.signIn("busy@x.test");
    const missing = "00000000-0000-4000-8000-000000000000";
    const requests = [
      ["POST", `/invoices/${missing}/void`], ["POST", "/invoices/bulk", { action: "void", invoiceIds: [missing] }], ["DELETE", `/customers/${missing}`],
    ];
    const send = ([method, path, body]) => limited.call(method, `/v1/orgs/${org.id}${path}`, { token: session, body });
    for (let i = 0; i < 30; i += 1) assert.notEqual((await send(requests[i % 3])).status, 429);
    for (const request of requests) assert.equal((await send(request)).status, 429);
  } finally {
    await limited.close();
  }
});
