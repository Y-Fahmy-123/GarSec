// If the policy can't answer, the answer is no. TC-X.2 (T-TEN-13).
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { decide } from "../../src/auth/policy.js";
import { startWorld } from "../support/world.js";

let world, a, invoice, policy;
before(async () => {
  policy = decide;
  world = await startWorld({ decide: (question) => policy(question) });
  ({ a } = await world.populate());
  invoice = await world.addInvoice(a);
});
after(() => world.close());

const never = () => new Promise(() => {});
const failures = {
  "an error": () => { throw new Error("connect ECONNREFUSED opa.internal"); },
  "a rejection": async () => { throw new Error("down"); },
  "no answer": never,
  "a truthy answer": () => true,
  "an unknown answer": () => "allowed",
  "an empty answer": () => undefined,
};
const stored = async () => JSON.stringify([await world.db.inspect("SELECT * FROM invoices"), await world.db.inspect("SELECT * FROM customers")]);

for (const [name, failure] of Object.entries(failures)) {
  test(`${name} from the policy is a 503, and nothing changes`, async () => {
    const token = await world.signIn(a.owner);
    const org = `/v1/orgs/${a.id}`;
    const before = await stored();
    policy = failure;
    try {
      for (const [method, path, body] of [
        ["GET", `${org}/customers`], ["POST", `${org}/customers`, { name: "X" }], ["DELETE", `${org}/customers/${invoice.customerId}`],
        ["GET", `${org}/invoices/${invoice.id}`], ["POST", `${org}/invoices/${invoice.id}/void`],
      ]) {
        const res = await world.call(method, path, { token, body });
        assert.deepEqual([res.status, res.json.code], [503, "unavailable"], path);
        assert.ok(!res.text.includes("opa"));
      }
      // The check for each ID in a bulk request fails the same way.
      policy = (question) => (question.operation === "bulkInvoices" ? "allow" : failure(question));
      const bulk = await world.call("POST", `${org}/invoices/bulk`, { token, body: { action: "void", invoiceIds: [invoice.id] } });
      assert.equal(bulk.status, 503);
    } finally {
      policy = decide;
    }
    assert.equal(await stored(), before);
  });
}

test("bulk asks the policy about every ID, and acts on none it refuses (SC-INV-4.1)", async () => {
  const ids = [invoice.id, (await world.addInvoice(a)).id, (await world.addInvoice(a)).id];
  const asked = [];
  policy = (question) => {
    asked.push(question.operation);
    return question.operation === "voidInvoice" ? "not_found" : decide(question);
  };
  const before = await stored();
  try {
    const res = await world.call("POST", `/v1/orgs/${a.id}/invoices/bulk`, { token: await world.signIn(a.owner), body: { action: "void", invoiceIds: ids } });
    assert.deepEqual(res.json.results.map(({ outcome }) => outcome), ["not_found", "not_found", "not_found"]);
  } finally {
    policy = decide;
  }
  assert.deepEqual(asked, ["bulkInvoices", "voidInvoice", "voidInvoice", "voidInvoice"]);
  assert.equal(await stored(), before);
});
