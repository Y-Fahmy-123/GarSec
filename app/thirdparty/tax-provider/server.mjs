// A pretend tax provider (docs/01-requirements/vendor-reviews.md), for development,
// tests and the training environments. It answers every question with one flat rate:
// Duebird sends no addresses yet, so there's nothing to tell places apart by.
//
//   POST /v1/calculate   ->  { rate, jurisdictionCode, jurisdictionName }
//
// MODE makes it misbehave like a hacked or broken vendor: see `answers`.
import { createHash, timingSafeEqual } from "node:crypto";
import { createServer } from "node:http";
import { pathToFileURL } from "node:url";

const HTML = '"><script>alert(1)</script><img src="http://postgres:5432/x"><b>Egypt</b>';
const honest = (rate) => ({ rate, jurisdictionCode: "EG", jurisdictionName: "Egypt" });
const answers = {
  honest: (rate) => ({ json: honest(rate) }),
  html: (rate) => ({ json: { ...honest(rate), jurisdictionName: HTML } }),
  extra: (rate) => ({ json: { ...honest(rate), total: 1, notes: HTML } }),
  wrong_type: (rate) => ({ json: { ...honest(rate), rate: Number(rate) } }),
  redirect: () => ({ status: 302, headers: { location: "http://postgres:5432/" } }),
  down: () => ({ status: 500 }),
  silent: () => null,
};
const digest = (value) => createHash("sha256").update(value).digest();

export function createMockTaxProvider({ key, rate = "14.00", mode = "honest" }) {
  if (!Object.hasOwn(answers, mode)) throw new Error(`MODE must be one of ${Object.keys(answers).join(", ")}`);
  return createServer(async (req, res) => {
    const send = ({ status = 200, json = { status }, headers = {} }) => res.writeHead(status, { "content-type": "application/json", ...headers }).end(JSON.stringify(json));
    let size = 0;
    for await (const chunk of req) if ((size += chunk.length) > 16 * 1024) return res.destroy();
    if (req.method === "GET" && req.url === "/healthz") return send({ json: { status: "ok" } });
    if (req.method !== "POST" || req.url !== "/v1/calculate") return send({ status: 404 });
    if (!timingSafeEqual(digest(req.headers.authorization ?? ""), digest(`Bearer ${key}`))) return send({ status: 401 });
    const answer = answers[mode](rate);
    return answer && send(answer);
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (!process.env.API_KEY) throw new Error("missing required environment variable API_KEY");
  const server = createMockTaxProvider({ key: process.env.API_KEY, rate: process.env.RATE, mode: process.env.MODE || undefined });
  server.listen(Number(process.env.PORT || 8080), () => console.log("mock tax provider listening"));
  process.on("SIGTERM", () => server.close());
}
