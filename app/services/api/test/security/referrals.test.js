// Plans, credit and referrals (REF-1). There are no criteria of its own beyond the
// cross-cutting ones, by the product manager's decision: farming credit is RA-005.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { nextRenewal } from "../../src/account/account.js";
import { startWorld } from "../support/world.js";

let world, a, b;
before(async () => {
  world = await startWorld();
  ({ a, b } = await world.populate());
});
after(() => world.close());

const get = async (what, org = a) => (await world.call("GET", `/v1/orgs/${org.id}/${what}`, { token: await world.signIn(org.owner) })).json;
async function refer(code, name) {
  const email = `owner@${name}.test`;
  await world.call("POST", "/v1/signup", { body: { email, organizationName: name, ...(code && { referralCode: code }) } });
  const { json: { id } } = await world.call("POST", "/v1/signup/verify", { body: { token: (await world.mailTo(email, "signup")).token } });
  return { id, owner: email };
}

test("an owner sees the plan, the credit and a link of their own", async () => {
  assert.deepEqual({ ...await get("account"), nextRenewal: null }, { plan: "starter", monthlyPrice: 0, creditBalance: 0, nextRenewal: null });
  const [mine, theirs] = [await get("referrals"), await get("referrals", b)];
  assert.match(mine.referralLink, /^https:\/\/app\.duebird\.test\/signup\?ref=[0-9A-F]{12}$/);
  assert.notEqual(mine.referralLink, theirs.referralLink);
  assert.deepEqual([mine.referredOrganizations, mine.creditEarned], [0, 0]);
});

test("credit is earned once, when the referred organization sends its first invoice", async () => {
  const code = (await get("referrals")).referralLink.split("ref=")[1];
  const referred = await refer(code, "referred");
  assert.equal((await get("referrals")).creditEarned, 0); // signing up isn't enough
  const [first, second] = [await world.addInvoice(referred), await world.addInvoice(referred)];
  assert.equal((await get("referrals")).creditEarned, 0); // nor is a draft
  await world.deliver(first.id);
  assert.deepEqual(await get("referrals"), { ...await get("referrals"), referredOrganizations: 1, creditEarned: 1000 });
  await world.deliver(second.id);
  assert.deepEqual([(await get("referrals")).creditEarned, (await get("account")).creditBalance], [1000, 1000]);
  assert.equal((await get("account", referred)).creditBalance, 0);
  assert.deepEqual([(await get("referrals", b)).creditEarned, (await get("account", b)).creditBalance], [0, 0]);
  assert.ok(!JSON.stringify(await get("referrals")).includes("referred.test")); // how many, not who
});

test("an unknown code, or none, earns nobody anything and stops nobody from signing up", async () => {
  const before = await world.db.inspect("SELECT id, credit_balance FROM organizations ORDER BY id");
  for (const [code, name] of [["NOSUCHCODE12", "unknown"], [undefined, "none"]]) await world.deliver((await world.addInvoice(await refer(code, name))).id);
  assert.deepEqual((await world.db.inspect("SELECT id, credit_balance FROM organizations ORDER BY id")).slice(0, before.length), before);
});

test("no service can write credit, plans or referrals itself, not even for a new organization", async () => {
  const [{ id }] = await world.db.inspect("SELECT id FROM organizations WHERE public_id = $1", [a.id]);
  for (const role of ["duebird_api", "duebird_worker", "duebird_payments", "duebird_recon"]) {
    for (const text of ["UPDATE organizations SET credit_balance = 1", "UPDATE organizations SET plan = 'business'", "UPDATE organizations SET referral_code = 'x'", "UPDATE organizations SET referred_by_code = 'x'",
      "INSERT INTO organizations (id, name, credit_balance) VALUES (999, 'x', 5)", "INSERT INTO referrals (organization_id, referred_organization_id, credit_amount) VALUES (1, 2, 5)", "UPDATE referrals SET credit_amount = 5", "SELECT credit_referral()"]) {
      const client = await world.db.poolFor(role).connect();
      try {
        await client.query("BEGIN");
        await client.query("SELECT set_config('app.current_org', $1, true)", [String(id)]);
        await assert.rejects(client.query(text, []), /permission denied/, `${role}: ${text}`);
      } finally {
        await client.query("ROLLBACK");
        client.release();
      }
    }
  }
});

test("the next renewal is the same day of the month, or the month's last", () => {
  const on = (created, today) => nextRenewal(new Date(`${created}T12:00:00Z`), new Date(`${today}T12:00:00Z`));
  assert.equal(on("2026-01-15", "2026-01-15"), "2026-02-15");
  assert.equal(on("2026-01-31", "2026-02-01"), "2026-02-28");
  assert.equal(on("2026-01-31", "2026-03-01"), "2026-03-31");
  assert.equal(on("2025-12-31", "2026-12-31"), "2027-01-31");
});
