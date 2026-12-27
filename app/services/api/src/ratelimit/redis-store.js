// What is in the `redis-sessions` instance (ADR-004), shared by every replica: counters
// for limits, and the sessions of people with a browser (auth/sessions.js).
import { createClient } from "@redis/client";
import { describeError, log } from "../log.js";

// One script, so a counter can never be left without an expiry.
const HIT = `
local count = redis.call('INCR', KEYS[1])
if count == 1 then redis.call('PEXPIRE', KEYS[1], ARGV[1]) end
return { count, redis.call('PTTL', KEYS[1]) }`;

export function createRedisStore(url) {
  const client = createClient({
    url,
    disableOfflineQueue: true, // while disconnected, fail at once instead of waiting
    commandOptions: { timeout: 1_000 },
    socket: { connectTimeout: 3_000, reconnectStrategy: (retries) => Math.min(100 * 2 ** retries, 5_000) },
  });
  client.on("error", (error) => log("redis.error", describeError(error)));
  // Not awaited: until it connects, limited routes answer 503.
  client.connect().catch((error) => log("redis.error", describeError(error)));

  return {
    async hit(key, windowMs) {
      const [count, resetMs] = await client.eval(HIT, { keys: [key], arguments: [String(windowMs)] });
      return { count, resetMs };
    },
    get: (key) => client.get(key),
    async set(key, value, ttlMs) {
      await client.set(key, value, { expiration: { type: "PX", value: ttlMs } });
    },
    // Reads it and removes it in one step, so it can be used once.
    take: (key) => client.getDel(key),
    // Only if it's still there.
    async touch(key, ttlMs) {
      await client.pExpire(key, ttlMs);
    },
    async remove(key) {
      await client.del(key);
    },
    close: () => client.destroy(),
  };
}
