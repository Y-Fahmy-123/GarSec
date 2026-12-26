// Who gets which secret (TC-X.18, T-MON-17, T-WRK-08), read from the files that
// deploy the services.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { parse } from "yaml";

const read = (path) => readFile(new URL(`../../../../../${path}`, import.meta.url), "utf8");
const { services } = parse(await read("app/compose.yaml"));
const secretsOf = (name) => Object.values(services[name].environment).join(" ").match(/\$\{\w+/g).map((text) => text.slice(2)).filter((secret) => !secret.endsWith("_PORT")).sort();

test("in compose, each process gets its own secrets and only worker-money the provider's key (SC-X.18)", () => {
  assert.deepEqual(secretsOf("worker-general"), ["DB_WORKER_PASSWORD", "JOBS_GENERAL_PASSWORD"]);
  assert.deepEqual(secretsOf("worker-money"), ["DB_RECON_PASSWORD", "JOBS_MONEY_PASSWORD", "PAYMENT_PROVIDER_KEY"]);
  assert.deepEqual(secretsOf("scheduler"), ["JOBS_BEAT_PASSWORD"]);
  const holders = Object.keys(services).filter((name) => JSON.stringify(services[name].environment ?? {}).includes("${PAYMENT_PROVIDER_KEY"));
  assert.deepEqual(holders.sort(), ["payment-provider", "worker-money"]); // the provider knows its own key
});

test("in the cluster, only the worker-money branch names the provider's key", async () => {
  const workers = await read("deploy/duebird/templates/workers.yaml");
  const money = workers.split('else if eq .name "worker-money"')[1].split("{{- else }}")[0];
  assert.equal(workers.split("payment-provider-key").length, 2);
  assert.ok(money.includes("payment-provider-key"));
  assert.ok(!(await read("deploy/duebird/templates/deployment.yaml")).includes("payment-provider-key"));
});

test("each worker takes its own queue, and the two Redis users share no key", async () => {
  const rules = await read("deploy/duebird-data/files/redis-jobs.sh");
  const keys = (user) => new Set(new RegExp(`--user duebird_${user} on (.*)`).exec(rules)[1].match(/~[^"]+/g));
  assert.deepEqual([...keys("general")].filter((key) => keys("money").has(key)), []);
  assert.deepEqual([...keys("api")], ["~general"]);
  for (const queue of ["general", "money"]) assert.equal(services[`worker-${queue}`].command[services[`worker-${queue}`].command.indexOf("-Q") + 1], queue);
});
