// Requests with an Idempotency-Key (SC-RFD-1.3, SC-CRN-1.2). The key, a fingerprint
// of what was asked, and the answer are stored in the transaction that does the
// work. So a repeat gets the first answer, and work that failed leaves its key
// free. A copy that arrives at the same moment waits for the first to finish.
import { createHash } from "node:crypto";
import { conflict } from "./errors.js";

const keyReused = () => conflict("idempotency_key_reused", "This Idempotency-Key was already used for a different request.");

// `request`: everything that makes this request what it is, starting with the
// operation. `work` resolves to the answer, as plain JSON.
export async function once({ idempotency }, { key, request }, work) {
  const fingerprint = createHash("sha256").update(JSON.stringify(request)).digest();
  if (!await idempotency.claim(key, fingerprint)) {
    const first = await idempotency.find(key);
    if (!first || !fingerprint.equals(Buffer.from(first.fingerprint))) throw keyReused();
    return { answer: first.answer, repeated: true };
  }
  const answer = await work();
  await idempotency.finish(key, answer);
  return { answer, repeated: false };
}
