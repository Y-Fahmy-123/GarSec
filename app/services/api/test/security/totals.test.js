// Invoice arithmetic. TC-INV-1.1 (T-MON-26).
import { test } from "node:test";
import assert from "node:assert/strict";
import { randomInt } from "node:crypto";
import { calculateTotals, MAX_AMOUNT } from "../../src/invoices/totals.js";

const line = (quantity, unitAmount) => ({ description: "x", quantity, unitAmount });

test("totals equal an independent calculation", () => {
  for (let run = 0; run < 2_000; run += 1) {
    const lines = Array.from({ length: randomInt(1, 200) }, () => line(randomInt(1, 50), randomInt(0, 1_000_000)));
    const taxRate = randomInt(0, 5_001);
    // Small enough here for plain numbers to be exact, and done with a remainder.
    const subtotal = lines.reduce((sum, { quantity, unitAmount }) => sum + quantity * unitAmount, 0);
    const product = subtotal * taxRate;
    const rest = product % 10_000;
    const tax = (product - rest) / 10_000 + (rest >= 5_000 ? 1 : 0);
    assert.deepEqual(calculateTotals(lines, taxRate), { subtotal, tax, total: subtotal + tax });
  }
});

test("rounding edges, zero and the exact maximum", () => {
  assert.deepEqual(calculateTotals([line(1, 0)], 1_400), { subtotal: 0, tax: 0, total: 0 });
  assert.equal(calculateTotals([line(1, 49)], 100).tax, 0); // 0.49
  assert.equal(calculateTotals([line(1, 50)], 100).tax, 1); // 0.50
  assert.equal(calculateTotals([line(3, 33)], 100).tax, 1); // on the sum, not per line
  assert.equal(calculateTotals([line(1, MAX_AMOUNT)], 0).total, MAX_AMOUNT);
});

test("anything over the maximum is refused, including by tax or past 2^53", () => {
  const refused = (lines, rate = 0) => assert.throws(() => calculateTotals(lines, rate), { status: 400, code: "amount_too_large" });
  refused([line(1, MAX_AMOUNT), line(1, 1)]);
  refused([line(2, MAX_AMOUNT / 2 + 1)]);
  refused([line(1, MAX_AMOUNT)], 1);
  refused(Array.from({ length: 200 }, () => line(1_000_000, MAX_AMOUNT)), 5_000);
});

test("amounts and rates that aren't whole or are out of range never get a total", () => {
  for (const bad of [line(1, -1), line(1, 0.5), line(0, 5), line(-1, 5), line(1.5, 5), line(1, NaN), line(1, Infinity), line(1, "5"), line(1, 2 ** 60)]) {
    assert.throws(() => calculateTotals([bad], 0), { status: 400 });
  }
  for (const rate of [-1, 0.14, 5_001, NaN, undefined, "14"]) assert.throws(() => calculateTotals([line(1, 1)], rate), TypeError);
});
