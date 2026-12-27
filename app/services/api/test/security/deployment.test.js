// Who gets which secret (TC-X.18, T-MON-17, T-WRK-08), read from the files that
// deploy the services.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { parse } from "yaml";

const read = (path) => readFile(new URL(`../../../../../${path}`, import.meta.url), "utf8");
const { services, networks } = parse(await read("app/compose.yaml"));
const secretsOf = (name) => Object.values(services[name].environment).join(" ").match(/\$\{\w+/g).map((text) => text.slice(2)).filter((secret) => !secret.endsWith("_PORT")).sort();

test("in compose, each process gets its own secrets and only worker-money the provider's key (SC-X.18)", () => {
  assert.deepEqual(secretsOf("worker-general"), ["DB_WORKER_PASSWORD", "FILES_WORKER_PASSWORD", "JOBS_GENERAL_PASSWORD", "TAX_PROVIDER_KEY"]);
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

test("in compose, the renderer has no secret, no neighbour but the worker, and no way out (SC-PDF-1.3)", () => {
  const { renderer } = services;
  assert.equal(renderer.environment, undefined);
  assert.equal(renderer.volumes, undefined);
  assert.deepEqual(renderer.networks, ["render"]);
  assert.deepEqual(networks.render, { internal: true });
  assert.deepEqual(Object.keys(services).filter((name) => services[name].networks?.includes("render")).sort(), ["renderer", "worker-general"]);
  assert.deepEqual([renderer.read_only, renderer.cap_drop, renderer.cap_add, renderer.privileged], [true, ["ALL"], undefined, undefined]);
  assert.deepEqual(renderer.security_opt, ["no-new-privileges:true", "seccomp:services/renderer/seccomp/renderer.json"]);
});

test("only the file store's setup has its administrator's password, and the store itself isn't published", () => {
  const holders = Object.keys(services).filter((name) => JSON.stringify(services[name].environment ?? {}).includes("${FILES_ADMIN_PASSWORD"));
  assert.deepEqual(holders.sort(), ["files", "files-setup"]);
  assert.equal(services.files.ports, undefined);
});

test("in the cluster, the renderer gets no secret and its policies allow the worker in and nothing out", async () => {
  const chart = await read("deploy/duebird/templates/renderer.yaml");
  assert.doesNotMatch(chart, /secret|envFrom|configMap/i);
  assert.match(chart, /localhostProfile: duebird\/renderer\.json/);
  for (const environment of ["staging", "prod"]) {
    const policies = (await read(`infra/policies/${environment}.yaml`)).split(/^---$/m).map((text) => parse(text));
    // Would the policy apply to the renderer's pod?
    const selects = ({ spec: { podSelector: { matchLabels, matchExpressions = [] } } }) => (matchLabels?.app ?? "renderer") === "renderer"
      && matchExpressions.every(({ key, operator, values }) => key === "app" && (operator === "In") === values.includes("renderer"));
    const applied = policies.filter(selects);
    assert.deepEqual(applied.flatMap(({ spec }) => spec.egress ?? []), [], environment);
    assert.ok(applied.some(({ spec }) => spec.policyTypes.includes("Egress")), "something must deny it");
    assert.deepEqual(applied.flatMap(({ spec }) => spec.ingress ?? []), [
      { from: [{ podSelector: { matchLabels: { app: "worker-general" } } }], ports: [{ protocol: "TCP", port: 9000 }] }], environment);
  }
});
