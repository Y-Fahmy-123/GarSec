// The only way this service makes outbound HTTP calls (ADR-009, SC-X.11).
//
// - Only origins named when the client is created can be called.
// - HTTPS on port 443 to globally routable addresses, checked on the address
//   actually connected to, so a DNS answer that changes later doesn't help.
// - Redirects are never followed; a redirect is an error.
// - Connect, total time and response size are bounded.
//
// `internal: true` is for Duebird's own services (Keycloak), which live on
// private addresses without TLS (RA-001). It lifts the address and HTTPS rules
// for the listed origins and nothing else. Never use it for a URL that a
// customer can influence.
import dns from "node:dns";
import { isIP } from "node:net";
import { Agent, request } from "undici";
import { isPublicAddress } from "./addresses.js";

const CONNECT_TIMEOUT_MS = 3_000;
const TOTAL_TIMEOUT_MS = 10_000;
const MAX_RESPONSE_BYTES = 1024 * 1024;

export class OutboundError extends Error {
  constructor(code, options) {
    super(`outbound request failed: ${code}`, options);
    this.name = "OutboundError";
    this.code = code;
  }
}

function publicOnlyLookup(lookup) {
  return (hostname, options, callback) => {
    lookup(hostname, { ...options, all: true }, (error, addresses) => {
      if (error) return callback(error);
      if (addresses.length === 0 || !addresses.every(({ address }) => isPublicAddress(address))) {
        return callback(new OutboundError("address_refused"));
      }
      if (options.all) return callback(null, addresses);
      return callback(null, addresses[0].address, addresses[0].family);
    });
  };
}

// For addresses that a customer chose, such as their identity provider's: any
// host, under the full public rules, with nothing internal ever allowed.
export function createPublicClient({ lookup = dns.lookup } = {}) {
  return {
    async get(target) {
      const url = parseUrl(target);
      const client = createSafeClient({ allowedOrigins: [url.origin], lookup });
      try {
        return await client.request(url);
      } finally {
        await client.close();
      }
    },
    // Refuses an address that `get` would refuse, without calling it.
    async check(target) {
      const url = parseUrl(target);
      checkPublic(url);
      await new Promise((resolve, reject) => publicOnlyLookup(lookup)(
        url.hostname.replace(/^\[|\]$/g, ""), { all: true }, (error) => (error ? reject(asOutbound(error)) : resolve())));
    },
  };
}

const asOutbound = (error) => (error instanceof OutboundError ? error : new OutboundError("lookup_failed", { cause: error }));

function parseUrl(target) {
  try {
    return new URL(target);
  } catch {
    throw new OutboundError("invalid_url");
  }
}

function checkPublic(url) {
  if (url.username || url.password) throw new OutboundError("credentials_in_url");
  if (url.protocol !== "https:" || url.port !== "") throw new OutboundError("https_required");
  // A literal address never reaches the DNS lookup, so it's checked here.
  const host = url.hostname.replace(/^\[|\]$/g, "");
  if (isIP(host) && !isPublicAddress(host)) throw new OutboundError("address_refused");
}

export function createSafeClient({
  allowedOrigins,
  internal = false,
  totalTimeoutMs = TOTAL_TIMEOUT_MS,
  lookup = dns.lookup,
}) {
  const allowed = new Set(allowedOrigins.map((origin) => new URL(origin).origin));
  const dispatcher = new Agent({
    maxResponseSize: MAX_RESPONSE_BYTES,
    connect: {
      timeout: CONNECT_TIMEOUT_MS,
      lookup: internal ? lookup : publicOnlyLookup(lookup),
    },
  });

  function check(url) {
    if (!allowed.has(url.origin)) throw new OutboundError("host_not_allowed");
    if (url.username || url.password) throw new OutboundError("credentials_in_url");
    if (!internal) checkPublic(url);
  }

  return {
    async request(target, { method = "GET", headers = {}, body } = {}) {
      const url = new URL(target);
      check(url);
      let status, responseHeaders, text;
      try {
        // One signal covers headers and body, so a slow drip can't hold it open.
        const response = await request(url, {
          method, headers, body, dispatcher, signal: AbortSignal.timeout(totalTimeoutMs),
        });
        status = response.statusCode;
        responseHeaders = response.headers;
        text = await response.body.text();
      } catch (error) {
        if (error instanceof OutboundError) throw error;
        throw new OutboundError(error?.name === "TimeoutError" ? "timeout" : "request_failed", { cause: error });
      }
      if (status >= 300 && status < 400) throw new OutboundError("redirect_refused");
      return { status, headers: responseHeaders, text };
    },
    close: () => dispatcher.close(),
  };
}
