// A pretend SMS provider (docs/01-requirements/vendor-reviews.md), for development,
// tests and the training environments. No phone ever gets a message.
//
//   POST /v1/messages              ->  { id, reference, status }
//   GET  /v1/messages?reference=   ->  { messages: [ ... ] }, none or one, with its text
//
// The same Idempotency-Key gives the same message. MODE makes it misbehave: see `modes`.
import { createHash, randomUUID, timingSafeEqual } from "node:crypto";
import { createServer } from "node:http";
import { pathToFileURL } from "node:url";

const KEPT = 1_000; // the oldest are forgotten first
const modes = {
  honest: {},
  refuse: { instead: { status: 422 } },
  down: { instead: { status: 503 } },
  redirect: { instead: { status: 302, headers: { location: "http://postgres:5432/" } } },
  wrong_type: { instead: { json: { id: 7, reference: null, status: "<b>sent</b>" } } },
  lost: { silent: true }, // takes the message, and never says so
};
const digest = (value) => createHash("sha256").update(value).digest();
const isText = (value, max) => typeof value === "string" && value.length > 0 && value.length <= max;

export function createMockSmsProvider({ key, mode = "honest" }) {
  if (!Object.hasOwn(modes, mode)) throw new Error(`MODE must be one of ${Object.keys(modes).join(", ")}`);
  const messages = new Map(); // Idempotency-Key -> message
  const server = createServer(async (req, res) => {
    const send = ({ status = 200, json = { status }, headers = {} }) => res.writeHead(status, { "content-type": "application/json", ...headers }).end(JSON.stringify(json));
    const chunks = [];
    let size = 0;
    for await (const chunk of req) {
      if ((size += chunk.length) > 16 * 1024) return res.destroy();
      chunks.push(chunk);
    }
    const url = new URL(req.url, "http://mock");
    if (req.method === "GET" && url.pathname === "/healthz") return send({ json: { status: "ok" } });
    if (url.pathname !== "/v1/messages") return send({ status: 404 });
    if (!timingSafeEqual(digest(req.headers.authorization ?? ""), digest(`Bearer ${key}`))) return send({ status: 401 });
    if (req.method === "GET") {
      const found = messages.get(url.searchParams.get("reference"));
      return send({ json: { messages: found ? [found] : [] } });
    }
    if (req.method !== "POST") return send({ status: 404 });
    const { instead, silent } = modes[mode];
    if (instead) return send(instead);

    let body;
    try {
      body = JSON.parse(Buffer.concat(chunks).toString());
    } catch {
      return send({ status: 400 });
    }
    const { reference, to, text } = body ?? {};
    if (!isText(reference, 100) || req.headers["idempotency-key"] !== reference || !isText(text, 1_000)) return send({ status: 400 });
    if (!/^\+[1-9][0-9]{6,14}$/.test(to)) return send({ status: 422 });
    if (!messages.has(reference)) {
      messages.set(reference, { id: `sms_${randomUUID()}`, reference, to, text, status: "sent" });
      if (messages.size > KEPT) messages.delete(messages.keys().next().value);
    }
    const { id, status } = messages.get(reference);
    return silent ? undefined : send({ json: { id, reference, status } });
  });
  return { server, messages };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (!process.env.API_KEY) throw new Error("missing required environment variable API_KEY");
  const { server } = createMockSmsProvider({ key: process.env.API_KEY, mode: process.env.MODE || undefined });
  server.listen(Number(process.env.PORT || 8080), () => console.log("mock SMS provider listening"));
  process.on("SIGTERM", () => server.close());
}
