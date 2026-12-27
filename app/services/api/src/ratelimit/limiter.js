// Enforces the rate-limit classes of docs/01-requirements/sensitive-flows.md, in
// fixed windows.
import { createHash } from "node:crypto";
import { rateLimited, unavailable } from "../errors.js";
import { clientKey } from "./client-ip.js";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

export const limits = {
  "public-auth": { max: 10, windowMs: MINUTE },
  standard: { max: 300, windowMs: MINUTE },
  sensitive: { max: 30, windowMs: HOUR },
  // Uploads and exports count together.
  expensive: { max: 10, windowMs: HOUR },
  // Manual reminders. Text messages also have a daily limit, counted in the database.
  costly: { max: 300, windowMs: HOUR },
  // Any address that tries staff routes, before anyone has looked at its cookie.
  admin: { max: 300, windowMs: MINUTE },
  // Not a limit: how many organizations one staff member opens in an hour before someone
  // should ask why (ADR-008).
  "staff-volume": { max: 30, windowMs: HOUR },
  "webhook-in": { max: 600, windowMs: MINUTE },
  // The threshold for the signup flow, on top of its `public-auth` class.
  signup: { max: 5, windowMs: HOUR },
  // The other half of `public-auth`: one email address or token.
  target: { max: 5, windowMs: HOUR },
};

export function createRateLimiter({ store, log }) {
  async function count(req, name, key) {
    const { max, windowMs } = limits[name];
    let hit;
    try {
      hit = await store.hit(`rl:${name}:${key}`, windowMs);
    } catch (error) {
      // Without the counter there is no limit, so refuse (CLAUDE.md rule 6).
      throw unavailable(error);
    }
    if (hit.count <= max) return null;
    log("rate_limit.exceeded", { requestId: req.id, limit: name, key, count: hit.count });
    return hit;
  }

  const enforce = (name, keyOf) => async function enforceLimit(req, res, next) {
    try {
      const hit = await count(req, name, keyOf(req));
      if (!hit) return next();
      res.set("retry-after", String(Math.max(1, Math.ceil(hit.resetMs / 1000))));
      return next(rateLimited());
    } catch (error) {
      return next(error);
    }
  };

  // Hashed, because keys are logged and emails and tokens mustn't be (SC-X.9).
  const targetKey = (value) => createHash("sha256").update(value).digest("hex");

  return {
    // `public-auth`, `signup` and `webhook-in` count the client's address. `standard` counts
    // the signed-in user or the API key, wherever they connect from, and falls back to the
    // address when there is no valid token.
    limit: (name) => enforce(name, (req) => {
      const { session } = req;
      return name === "standard" && session
        ? `user:${session.apiToken ? "key" : session.view ? "staff" : session.provider ? "sso" : "direct"}:${session.subject}` : clientKey(req);
    }),
    // After `requireStaff`. Staff belong to no organization, so they're counted one by one.
    limitStaff: (name) => enforce(name, (req) => `user:staff:${req.staff.subject}`),
    async watchStaff(req, _res, next) {
      try {
        const hit = await count(req, "staff-volume", `staff:${req.staff.subject}`);
        if (hit) log("admin.unusual_volume", { alert: true, requestId: req.id, staff: req.staff.subject, count: hit.count });
        return next();
      } catch (error) {
        return next(error);
      }
    },
    // Counts the organization, so it goes after `authorize`: strangers can't use
    // up an organization's allowance.
    limitOrganization: (name) => enforce(name, (req) => `org:${req.membership.organizationId}`),
    limitToken: enforce("target", (req) => targetKey(req.body.token)),
    // True while `email` is within its limit. The caller refuses silently, so
    // the answer doesn't depend on the address.
    withinEmailLimit: async (req, email) => !await count(req, "target", targetKey(email)),
  };
}
