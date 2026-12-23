// node send.mjs <safe|open> <task> <json kwargs> [delaySeconds]
import { connect, publish } from "./publisher.mjs";
const [where, task, kwargs, delay] = process.argv.slice(2);
const url = where === "open" ? "redis://redis-open:6379" : "redis://api:api-spike-pw@redis:6379";
const c = await connect(url);
console.log(await publish(c, task, JSON.parse(kwargs), { delaySeconds: Number(delay || 0) }));
await c.close();
