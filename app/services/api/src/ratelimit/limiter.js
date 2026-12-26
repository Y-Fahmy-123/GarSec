// Enforces the rate-limit classes of docs/01-requirements/sensitive-flows.md.
// Every limit here is counted per client IP, in fixed windows.
import { rateLimited, unavailable } from "../errors.js";
import { clientKey } from "./client-ip.js";

const MINUTE = 60_000;

export const limits = {
  "public-auth": { max: 10, windowMs: MINUTE },
  standard: { max: 300, windowMs: MINUTE },
  // The threshold for the signup flow, on top of its `public-auth` class.
  signup: { max: 5, windowMs: 60 * MINUTE },
};

export function createRateLimiter({ store, log }) {
  return function limit(name) {
    const { max, windowMs } = limits[name];
    return async function enforceLimit(req, res, next) {
      const ip = clientKey(req);
      let hit;
      try {
        hit = await store.hit(`rl:${name}:${ip}`, windowMs);
      } catch (error) {
        // Without the counter there is no limit, so refuse (CLAUDE.md rule 6).
        return next(unavailable(error));
      }
      if (hit.count <= max) return next();
      log("rate_limit.exceeded", { requestId: req.id, limit: name, ip, count: hit.count });
      res.set("retry-after", String(Math.max(1, Math.ceil(hit.resetMs / 1000))));
      return next(rateLimited());
    };
  };
}
