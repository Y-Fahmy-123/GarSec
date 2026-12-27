// Who gets which secret (TC-X.18, T-MON-17, T-WRK-08), read from the files that
// deploy the services.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { parse } from "yaml";
import { setUpFiles } from "../../src/files/setup.js";

const read = (path) => readFile(new URL(`../../../../../${path}`, import.meta.url), "utf8");
const { services, networks } = parse(await read("app/compose.yaml"));
const secretsOf = (name) => Object.values(services[name].environment).join(" ").match(/\$\{\w+/g).map((text) => text.slice(2)).filter((secret) => !secret.endsWith("_PORT")).sort();

test("in compose, each process gets its own secrets and only worker-money the provider's key (SC-X.18)", () => {
  assert.deepEqual(secretsOf("worker-general"), ["DB_WORKER_PASSWORD", "FILES_WORKER_PASSWORD", "JOBS_GENERAL_PASSWORD", "SMS_PROVIDER_KEY", "TAX_PROVIDER_KEY", "WEBHOOK_SIGNING_KEY"]);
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

test("in compose, the mock SMS provider has one key, no neighbour but the worker, and no way out", () => {
  const { "sms-provider": sms } = services;
  assert.deepEqual([secretsOf("sms-provider").filter((name) => name !== "SMS_MODE"), sms.ports, sms.networks], [["SMS_PROVIDER_KEY"], undefined, ["sms"]]);
  assert.deepEqual([networks.sms, sms.read_only, sms.cap_drop], [{ internal: true }, true, ["ALL"]]);
  assert.deepEqual(Object.keys(services).filter((name) => services[name].networks?.includes("sms")).sort(), ["sms-provider", "worker-general"]);
});

test("only the API and worker-general can make a webhook's signing secret", async () => {
  const holders = Object.keys(services).filter((name) => JSON.stringify(services[name].environment ?? {}).includes("${WEBHOOK_SIGNING_KEY"));
  assert.deepEqual(holders.sort(), ["api", "worker-general"]);
  const general = (await read("deploy/duebird/templates/workers.yaml")).split('if eq .name "worker-general"')[1].split("{{- else if")[0];
  for (const key of ["webhook-signing-key", "sms-provider-key"]) assert.ok(general.includes(key), key);
  assert.equal((await read("deploy/duebird/templates/workers.yaml")).split("webhook-signing-key").length, 2);
});

test("only the API has the key that signs tokens, and every place that makes one makes an RSA key", async () => {
  const holders = Object.keys(services).filter((name) => JSON.stringify(services[name].environment ?? {}).includes("${API_TOKEN_SIGNING_KEY"));
  assert.deepEqual(holders, ["api"]);
  assert.equal((await read("deploy/duebird/templates/deployment.yaml")).split('"signing-key"').length, 2);
  assert.ok(!(await read("deploy/duebird/templates/workers.yaml")).includes('"signing-key"'));
  assert.match(await read("infra/secrets/make-secrets.sh"), /SIGNING_KEY:-\$\(openssl genpkey -algorithm RSA/);
});

test("the gateway serves the kinds of files that exist, as downloads that no browser guesses about (SC-ATT-1.3)", async () => {
  const rules = await read("deploy/duebird-data/files/files-gateway.Caddyfile");
  assert.match(rules, /\/duebird\/\(logos\|pdfs\|receipts\|reports\|exports\)\//);
  assert.match(rules, /X-Content-Type-Options nosniff/);
  assert.match(rules, /method GET/);
});

test("exports are deleted after 7 days and reports after 90, and neither service can do that itself (ADR-007)", async () => {
  const calls = [];
  await setUpFiles({ url: "http://files", bucket: "duebird", adminUser: "admin", adminPassword: "x", passwords: {} }, {
    async request(target, { body }) { calls.push([target, body]); return { status: 200 }; } });
  const rules = calls.find(([target]) => target.endsWith("?lifecycle="))[1];
  for (const [kind, days] of [["exports", 7], ["reports", 90]]) assert.match(rules, new RegExp(`<Prefix>${kind}/</Prefix></Filter><Status>Enabled</Status><Expiration><Days>${days}</Days>`));
  assert.equal(rules.split("<Rule>").length, 3); // nothing else is ever cleaned up
  const policies = calls.filter(([target]) => target.includes("add-canned-policy")).map(([target, body]) => [target.split("name=")[1], JSON.parse(body).Statement]);
  assert.deepEqual(policies.map(([name]) => name), ["duebird-api", "duebird-worker"]);
  const paths = (statement, action) => (statement.find(({ Action }) => Action[0] === action)?.Resource ?? []).map((path) => path.split("/").at(-2));
  const [[, api], [, worker]] = policies;
  assert.deepEqual([paths(api, "s3:DeleteObject"), paths(worker, "s3:DeleteObject")], [["receipts"], []]);
  for (const kind of ["reports", "exports"]) {
    assert.ok(paths(api, "s3:GetObject").includes(kind) && !paths(api, "s3:PutObject").includes(kind), kind);
    assert.ok(paths(worker, "s3:PutObject").includes(kind) && !paths(worker, "s3:GetObject").includes(kind), kind);
  }
});

test("only the file store's setup has its administrator's password, and the store itself isn't published", () => {
  const holders = Object.keys(services).filter((name) => JSON.stringify(services[name].environment ?? {}).includes("${FILES_ADMIN_PASSWORD"));
  assert.deepEqual(holders.sort(), ["files", "files-setup"]);
  assert.equal(services.files.ports, undefined);
});

test("in the cluster, the renderer and the mock SMS provider answer worker-general and reach nothing", async () => {
  const chart = await read("deploy/duebird/templates/renderer.yaml");
  assert.doesNotMatch(chart, /secret|envFrom|configMap/i);
  assert.match(chart, /localhostProfile: duebird\/renderer\.json/);
  for (const environment of ["staging", "prod"]) {
    const policies = (await read(`infra/policies/${environment}.yaml`)).split(/^---$/m).map((text) => parse(text));
    for (const [app, port] of [["renderer", 9000], ["sms-provider", 8080]]) {
      // Would the policy apply to this pod?
      const selects = ({ spec: { podSelector: { matchLabels, matchExpressions = [] } } }) => (matchLabels?.app ?? app) === app
        && matchExpressions.every(({ key, operator, values }) => key === "app" && (operator === "In") === values.includes(app));
      const applied = policies.filter(selects);
      assert.deepEqual(applied.flatMap(({ spec }) => spec.egress ?? []), [], environment);
      assert.ok(applied.some(({ spec }) => spec.policyTypes.includes("Egress")), "something must deny it");
      assert.deepEqual(applied.flatMap(({ spec }) => spec.ingress ?? []), [
        { from: [{ podSelector: { matchLabels: { app: "worker-general" } } }], ports: [{ protocol: "TCP", port }] }], environment);
    }
  }
});
