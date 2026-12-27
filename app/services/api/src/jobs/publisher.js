// Puts jobs in the `redis-jobs` instance, in Celery's JSON message format, version
// 2 (ADR-004, spike 2). https://docs.celeryq.dev/en/stable/internals/protocol.html
// The worker's tests read a message made here: publisher.test.js keeps the two alike.
import { randomUUID } from "node:crypto";
import { createClient } from "@redis/client";
import { describeError, log } from "../log.js";
import { jobs } from "./jobs.js";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export function buildMessage(name, args) {
  const job = Object.hasOwn(jobs, name) ? jobs[name] : null;
  if (!job) throw new TypeError("unknown job");
  const given = Object.keys(args);
  if (given.length !== job.ids.length || !job.ids.every((id) => Object.hasOwn(args, id) && UUID.test(args[id]))) {
    throw new TypeError("a job takes exactly its IDs");
  }
  const id = randomUUID();
  const body = [[], args, { callbacks: null, errbacks: null, chain: null, chord: null }];
  const message = {
    body: Buffer.from(JSON.stringify(body)).toString("base64"),
    "content-type": "application/json",
    "content-encoding": "utf-8",
    headers: {
      lang: "js", task: name, id, root_id: id, parent_id: null, group: null, retries: 0, timelimit: [null, null],
      eta: null, expires: null, argsrepr: "()", kwargsrepr: "{}", origin: "duebird-api",
    },
    properties: {
      correlation_id: id, reply_to: "", delivery_mode: 2, priority: 0, body_encoding: "base64", delivery_tag: randomUUID(),
      delivery_info: { exchange: "", routing_key: job.queue },
    },
  };
  return { queue: job.queue, message };
}

export function createPublisher(url) {
  const client = createClient({
    url,
    disableOfflineQueue: true, // while disconnected, fail at once instead of waiting
    commandOptions: { timeout: 1_000 },
    socket: { connectTimeout: 3_000, reconnectStrategy: (retries) => Math.min(100 * 2 ** retries, 5_000) },
  });
  client.on("error", (error) => log("jobs.redis_error", describeError(error)));
  client.connect().catch((error) => log("jobs.redis_error", describeError(error)));
  return {
    // Call it after the row is committed. If it fails, the row is still there, and
    // the worker's sweep finds it within a few minutes.
    async publish(name, args) {
      const { queue, message } = buildMessage(name, args);
      await client.lPush(queue, JSON.stringify(message));
    },
    close: () => client.destroy(),
  };
}
