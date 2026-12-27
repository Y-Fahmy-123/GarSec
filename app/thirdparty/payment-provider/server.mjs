// A pretend payment provider (ADR-001). It opens checkouts, shows a hosted page
// with buttons instead of card fields, and sends signed events. For development,
// the test suites and the training environments only: whoever opens a checkout can
// "pay" it, and no money or card data exists anywhere.
//
// Two keys, as real providers issue them:
//   CHECKOUT_KEY  may open and expire checkouts        (Duebird's API)
//   SECRET_KEY    may also read payments and refund them (Duebird's worker-money)
import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { setTimeout as sleep } from "node:timers/promises";
import { pathToFileURL } from "node:url";

const SESSION_MS = 30 * 60_000;
const RETRY_DELAYS_MS = [0, 1_000, 5_000, 30_000, 120_000];
const id = (prefix) => `${prefix}_${randomBytes(16).toString("hex")}`;
const digest = (value) => createHash("sha256").update(value).digest();
const escape = (text) => String(text).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

export const sign = (body, secret, seconds = Math.floor(Date.now() / 1000)) =>
  `t=${seconds},v1=${createHmac("sha256", secret).update(`${seconds}.`).update(body).digest("hex")}`;

export function createMockProvider({
  checkoutKey, secretKey, webhookUrl, webhookSecret, publicUrl, dataFile, retryDelaysMs = RETRY_DELAYS_MS, log = () => {},
}) {
  const state = {
    sessions: {}, byKey: {}, payments: [], refunds: {}, // refunds by idempotency key
    ...(dataFile && existsSync(dataFile) && JSON.parse(readFileSync(dataFile, "utf8"))),
  };
  const requests = []; // what Duebird asked for, for tests
  const save = () => {
    if (!dataFile) return;
    writeFileSync(`${dataFile}.new`, JSON.stringify(state));
    renameSync(`${dataFile}.new`, dataFile);
  };

  // Delivers one event, trying again like a real provider. Each try is signed anew.
  async function deliver(event) {
    const body = Buffer.from(JSON.stringify(event));
    for (const delay of retryDelaysMs) {
      await sleep(delay);
      // nosemgrep: raw-http-client-js -- this plays a vendor, and isn't part of Duebird
      const status = await fetch(webhookUrl(), {
        method: "POST", body, headers: { "content-type": "application/json", "provider-signature": sign(body, webhookSecret) },
        redirect: "error", signal: AbortSignal.timeout(10_000),
      }).then((res) => res.status, () => 0);
      log({ event: "webhook", id: event.id, type: event.type, status });
      if (status === 204) return true;
    }
    return false;
  }

  function pay(session, succeeded) {
    const payment = {
      id: id("pay"), sessionId: session.id, reference: session.reference, amount: session.amount, currency: session.currency,
      status: succeeded ? "succeeded" : "failed", amountRefunded: 0, createdAt: new Date().toISOString(),
    };
    state.payments.push(payment);
    if (succeeded) session.status = "complete";
    save();
    return deliver({
      id: id("evt"), type: `payment.${payment.status}`, created: Math.floor(Date.now() / 1000),
      data: { paymentId: payment.id, checkoutSessionId: session.id, amount: payment.amount, currency: payment.currency },
    });
  }

  const allowed = (req, ...keys) => {
    const given = digest(req.headers.authorization ?? "");
    return keys.some((key) => timingSafeEqual(given, digest(`Bearer ${key}`)));
  };
  async function readJson(req) {
    const chunks = [];
    let size = 0;
    for await (const chunk of req) {
      size += chunk.length;
      if (size > 64 * 1024) throw new Error("too large");
      chunks.push(chunk);
    }
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  }
  const isOpen = (session) => session?.status === "open" && Date.parse(session.expiresAt) > Date.now();

  async function route(req) {
    const url = new URL(req.url, "http://mock");
    const [, version, kind, name, action] = url.pathname.split("/");
    const operation = `${req.method} ${url.pathname}`;
    if (operation === "GET /healthz") return { json: { status: "ok" } };

    if (operation === "POST /v1/checkout/sessions") {
      if (!allowed(req, checkoutKey, secretKey)) return { status: 401 };
      const { reference, amount, currency, successUrl, cancelUrl } = await readJson(req);
      const key = req.headers["idempotency-key"];
      if (!key || !Number.isSafeInteger(amount) || amount < 1 || !/^[A-Z]{3}$/.test(currency)
        || ![successUrl, cancelUrl].every((target) => /^https?:\/\//.test(target))) return { status: 400 };
      requests.push({ operation, key, reference, amount, currency, successUrl, cancelUrl });
      if (!state.byKey[key]) {
        const session = {
          id: id("cs"), status: "open", reference, amount, currency, successUrl, cancelUrl, expiresAt: new Date(Date.now() + SESSION_MS).toISOString(),
        };
        state.sessions[session.id] = session;
        state.byKey[key] = session.id;
        save();
      }
      const session = state.sessions[state.byKey[key]];
      return { json: {
        id: session.id, url: `${publicUrl()}/checkout/${session.id}`, amount: session.amount, currency: session.currency, expiresAt: session.expiresAt,
      } };
    }
    if (req.method === "POST" && version === "v1" && url.pathname.endsWith("/expire")) {
      if (!allowed(req, checkoutKey, secretKey)) return { status: 401 };
      const session = state.sessions[url.pathname.split("/")[4]];
      if (!session) return { status: 404 };
      requests.push({ operation: "expire", id: session.id });
      if (session.status === "open") session.status = "expired";
      save();
      return { json: { id: session.id, status: session.status } };
    }
    // Oldest first, a page at a time. `after` is the last ID of the page before.
    if (operation === "GET /v1/payments") {
      if (!allowed(req, secretKey)) return { status: allowed(req, checkoutKey) ? 403 : 401 };
      const after = url.searchParams.get("after");
      const start = after ? state.payments.findIndex((payment) => payment.id === after) + 1 : 0;
      const page = state.payments.slice(start, start + 100);
      return { json: { payments: page, hasMore: start + 100 < state.payments.length } };
    }

    // A refund of part or all of a payment. The same key gives the same refund.
    if (operation === "POST /v1/refunds") {
      if (!allowed(req, secretKey)) return { status: allowed(req, checkoutKey) ? 403 : 401 };
      const { reference, paymentId, amount, currency } = await readJson(req);
      const key = req.headers["idempotency-key"];
      if (!key || typeof reference !== "string" || !Number.isSafeInteger(amount) || amount < 1) return { status: 400 };
      requests.push({ operation, key, reference, paymentId, amount, currency });
      const known = Object.hasOwn(state.refunds, key) ? state.refunds[key] : null;
      if (known) {
        const same = known.reference === reference && known.paymentId === paymentId && known.amount === amount && known.currency === currency;
        return same ? { json: known } : { status: 409 };
      }
      const payment = state.payments.find((entry) => entry.id === paymentId);
      if (payment?.status !== "succeeded" || payment.currency !== currency || amount > payment.amount - payment.amountRefunded) return { status: 422 };
      payment.amountRefunded += amount;
      state.refunds[key] = { id: id("re"), reference, paymentId, amount, currency, status: "succeeded", createdAt: new Date().toISOString() };
      save();
      return { json: state.refunds[key] };
    }
    if (operation === "GET /v1/refunds") {
      if (!allowed(req, secretKey)) return { status: allowed(req, checkoutKey) ? 403 : 401 };
      const reference = url.searchParams.get("reference");
      return { json: { refunds: Object.values(state.refunds).filter((refund) => refund.reference === reference) } };
    }

    // The hosted page: /checkout/<session>, and its two buttons.
    if (version === "checkout" && state.sessions[kind]) {
      const session = state.sessions[kind];
      if (req.method === "GET" && !name) return { html: page(session, isOpen(session)) };
      if (req.method === "POST" && !action && ["pay", "decline"].includes(name)) {
        if (!isOpen(session)) return { html: page(session, false), status: 409 };
        const delivery = pay(session, name === "pay");
        delivery.catch((error) => log({ event: "webhook_failed", error: error.name }));
        return { status: 303, location: name === "pay" ? session.successUrl : `/checkout/${session.id}` };
      }
    }
    return { status: 404 };
  }

  const page = (session, open) => `<!doctype html><html lang="en"><meta charset="utf-8"><title>Test checkout</title>
<body style="font-family:sans-serif;max-width:26rem;margin:4rem auto">
<h1>Test checkout</h1><p>This is a pretend payment provider. No card is needed and no money moves.</p>
<p><strong>${escape(session.currency)} ${(session.amount / 100).toFixed(2)}</strong></p>
${open ? `<form method="post" action="/checkout/${session.id}/pay"><button>Pay</button></form>
<form method="post" action="/checkout/${session.id}/decline"><button>Decline the card</button></form>
<p><a href="${escape(session.cancelUrl)}">Cancel</a></p>` : "<p>This checkout is closed.</p>"}</body></html>`;

  const server = createServer(async (req, res) => {
    let answer;
    try {
      answer = await route(req);
    } catch {
      answer = { status: 400 };
    }
    const { status = 200, json, html, location } = answer;
    res.writeHead(status, {
      "cache-control": "no-store", "x-content-type-options": "nosniff", "referrer-policy": "no-referrer",
      "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'",
      "content-type": html ? "text/html; charset=utf-8" : "application/json", ...(location && { location }),
    });
    res.end(html ?? JSON.stringify(json ?? { status }));
  });
  return { server, state, requests, deliver };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const required = (name) => {
    if (!process.env[name]) throw new Error(`missing required environment variable ${name}`);
    return process.env[name];
  };
  const publicUrl = required("PUBLIC_URL").replace(/\/+$/, "");
  const webhookUrl = required("WEBHOOK_URL");
  const { server } = createMockProvider({
    checkoutKey: required("CHECKOUT_KEY"), secretKey: required("SECRET_KEY"), webhookUrl: () => webhookUrl,
    webhookSecret: required("WEBHOOK_SECRET"), publicUrl: () => publicUrl, dataFile: process.env.DATA_FILE,
    log: (entry) => console.log(JSON.stringify({ at: new Date().toISOString(), ...entry })),
  });
  server.listen(Number(process.env.PORT || 8080), () => console.log("mock payment provider listening"));
  process.on("SIGTERM", () => server.close());
}
