// Sessions of people who use a browser (ADR-005). The cookie holds a random ID and nothing
// else; what it stands for is in Redis, under the ID's hash, so a look into Redis gives
// nobody a cookie. Staff have a cookie, a realm and limits of their own.
import { InvalidTokenError } from "./tokens.js";
import { hashToken, newToken } from "../random.js";

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

// How long one lasts without a request, and in total (SC-AUTH-3.3).
export const KINDS = Object.freeze({
  member: { cookie: "__Host-duebird_session", idleMs: 3 * DAY, totalMs: 30 * DAY },
  staff: { cookie: "__Host-duebird_staff", idleMs: 30 * MINUTE, totalMs: 8 * 60 * MINUTE },
});
const ID = /^[A-Za-z0-9_-]{43}$/;

export function readCookie(req, name) {
  const found = (req.get("cookie") ?? "").split(";").map((pair) => pair.trim()).filter((pair) => pair.startsWith(`${name}=`));
  // Two with the same name: one of them isn't ours.
  return found.length === 1 ? found[0].slice(name.length + 1) : undefined;
}
// __Host-: this host only, HTTPS only, every path. Script can't read it (SC-AUTH-3.2).
export const setCookie = (res, name, value, maxAgeMs) =>
  res.append("set-cookie", `${name}=${value}; Path=/; Max-Age=${Math.floor(maxAgeMs / 1000)}; Secure; HttpOnly; SameSite=Lax`);
export const clearCookie = (res, name) => setCookie(res, name, "", 0);

const keyOf = (id) => `session:${hashToken(id).toString("hex")}`;

// `appOrigin`: the web app's, the only place that may change something with a cookie.
export function createSessions({ store, appOrigin, now = Date.now }) {
  // The session that a request's cookie stands for, or null. Being used keeps it alive, up
  // to its total limit.
  async function read(kind, req) {
    const { cookie, idleMs, totalMs } = KINDS[kind];
    const id = readCookie(req, cookie);
    if (!id || !ID.test(id)) return null;
    const text = await store.get(keyOf(id));
    const session = text && JSON.parse(text);
    // The kind is stored too: a member's ID in the staff cookie opens nothing.
    if (!session || session.kind !== kind) return null;
    const left = session.startedAt + totalMs - now();
    if (left <= 0) return null;
    // Only the time changes, so this can't bring back one that was ended meanwhile.
    await store.touch(keyOf(id), Math.min(idleMs, left));
    return { ...session, id };
  }

  async function write(res, session) {
    const { cookie, idleMs, totalMs } = KINDS[session.kind];
    const id = newToken();
    const left = session.startedAt + totalMs - now();
    await store.set(keyOf(id), JSON.stringify(session), Math.min(idleMs, left));
    setCookie(res, cookie, id, left);
  }

  return {
    read,

    // Browsers send cookies along with requests that other sites start. For anything but
    // reading, the browser has to say that ours did (T-TEN-33).
    assertOwnOrigin(req) {
      // Same-site navigations and some proxies drop the Origin header; only a header that
      // is present and wrong means another site started the request.
      const origin = req.get("origin");
      if (!["GET", "HEAD"].includes(req.method) && origin !== undefined && origin !== appOrigin) throw new InvalidTokenError("foreign_origin");
    },

    // Always under a new ID, and the old one stops working (SC-AUTH-3.4).
    async start(kind, req, res, person) {
      const old = readCookie(req, KINDS[kind].cookie);
      if (old && ID.test(old)) await store.remove(keyOf(old));
      await write(res, { ...person, kind, startedAt: now() });
    },
    async change(res, { id, ...session }, changes) {
      await store.remove(keyOf(id));
      await write(res, { ...session, ...changes });
    },
    async end(res, { id, kind }) {
      await store.remove(keyOf(id));
      clearCookie(res, KINDS[kind].cookie);
    },
  };
}
