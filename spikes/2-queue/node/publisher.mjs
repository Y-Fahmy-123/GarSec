// Publishes one job in Celery's message protocol, version 2, through Redis.
// https://docs.celeryq.dev/en/stable/internals/protocol.html
import { randomUUID } from "node:crypto";
import { createClient } from "redis";

export async function connect(url) {
  const client = createClient({ url, socket: { reconnectStrategy: false } });
  client.on("error", () => {});
  await client.connect();
  return client;
}

export function buildMessage(task, kwargs, { queue = "celery", delaySeconds = 0 } = {}) {
  const id = randomUUID();
  // The body is [positional args, keyword args, workflow options we never use].
  const body = [[], kwargs, { callbacks: null, errbacks: null, chain: null, chord: null }];
  const message = {
    body: Buffer.from(JSON.stringify(body)).toString("base64"),
    "content-type": "application/json",
    "content-encoding": "utf-8",
    headers: {
      lang: "js", task, id, root_id: id, parent_id: null, group: null,
      retries: 0, timelimit: [null, null], expires: null,
      eta: delaySeconds ? new Date(Date.now() + delaySeconds * 1000).toISOString() : null,
      argsrepr: "()", kwargsrepr: "(hidden)",        // shown in Flower, so never put values here
      origin: "duebird-api",
    },
    properties: {
      correlation_id: id, reply_to: "", delivery_mode: 2, priority: 0,
      body_encoding: "base64", delivery_tag: randomUUID(),
      delivery_info: { exchange: "", routing_key: queue },
    },
  };
  return { id, queue, message };
}

export async function publish(client, task, kwargs, options) {
  const { id, queue, message } = buildMessage(task, kwargs, options);
  await client.lPush(queue, JSON.stringify(message));
  return id;
}
