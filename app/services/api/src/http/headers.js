// What every answer of the API carries, errors included (SC-WEB-1.2), and who may read
// answers from another origin (SC-WEB-1.1).

// The API has no pages. If a browser ever shows an answer as one, it can load nothing, run
// nothing and be framed by nobody.
const HEADERS = {
  "content-security-policy": "default-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  "strict-transport-security": "max-age=63072000; includeSubDomains",
  "x-content-type-options": "nosniff",
  "referrer-policy": "no-referrer",
};

export const securityHeaders = (_req, res, next) => {
  res.set(HEADERS);
  next();
};

// `appOrigin` exactly, compared as a whole. Any other origin gets an answer without these
// headers, which its browser then keeps from it.
export const cors = (appOrigin) => (req, res, next) => {
  res.vary("origin"); // also for the others, so no cache hands one the other's answer
  const origin = req.get("origin");
  if (origin === undefined || origin !== appOrigin) return next();
  res.set({ "access-control-allow-origin": appOrigin, "access-control-allow-credentials": "true", "access-control-expose-headers": "retry-after, x-request-id" });
  if (req.method !== "OPTIONS" || req.get("access-control-request-method") === undefined) return next();
  res.set({
    "access-control-allow-methods": "GET, POST, PUT, PATCH, DELETE", "access-control-allow-headers": "content-type, idempotency-key", "access-control-max-age": "600" });
  return res.status(204).end();
};
