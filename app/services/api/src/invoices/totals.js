// What an invoice adds up to (SC-INV-1.1). Whole minor units only. BigInt,
// because one allowed line can already pass what a JavaScript number holds.
import { ApiError, badRequest } from "../errors.js";

export const MAX_AMOUNT = 100_000_000_000; // the contract's bound for every amount
const MAX_TAX_RATE = 5_000; // 50%, see docs/01-requirements/vendor-reviews.md

const tooLarge = () => new ApiError(400, "amount_too_large", "The invoice total is too large.");

// `taxRate` is in hundredths of a percent. Tax is on the subtotal, rounded half up.
export function calculateTotals(lineItems, taxRate) {
  if (!Number.isInteger(taxRate) || taxRate < 0 || taxRate > MAX_TAX_RATE) throw new TypeError("invalid tax rate");
  let sum = 0n;
  for (const { quantity, unitAmount } of lineItems) {
    if (!Number.isSafeInteger(quantity) || !Number.isSafeInteger(unitAmount) || quantity < 1 || unitAmount < 0) throw badRequest();
    sum += BigInt(quantity) * BigInt(unitAmount);
  }
  const tax = (sum * BigInt(taxRate) + 5_000n) / 10_000n;
  const total = sum + tax;
  if (total > BigInt(MAX_AMOUNT)) throw tooLarge();
  return { subtotal: Number(sum), tax: Number(tax), total: Number(total) };
}
