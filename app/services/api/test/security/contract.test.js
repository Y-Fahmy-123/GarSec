// The API serves what the contract says, and new code stays on the paved roads.
// TC-X.15 (route list), TC-X.4, TC-X.6, plus static checks for CLAUDE.md rule 1.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import { parse } from "yaml";
import { createApp } from "../../src/app.js";
import { schemas } from "../../src/contract.js";
import { delta, startWorld } from "../support/world.js";

const contract = parse(await readFile(new URL("../../../../../api/openapi.yaml", import.meta.url), "utf8"));

test("every served route is in the contract, with roles and a rate-limit class", () => {
  const operational = ["get /", "get /healthz"]; // probes, not part of the product API
  const served = createApp()._router.stack.filter((layer) => layer.route)
    .flatMap(({ route }) => Object.keys(route.methods).map((method) => `${method} ${route.path}`))
    .filter((route) => !operational.includes(route));
  assert.ok(served.length > 0);
  for (const route of served) {
    const [method, path] = route.split(" ");
    const operation = contract.paths[path]?.[method];
    assert.ok(operation, `${route} is not in api/openapi.yaml`);
    assert.ok(operation["x-roles"]?.length && operation["x-rate-limit-class"], `${route} lacks x-roles or a rate class`);
  }
});

test("the API has no route that takes a sign-in password (ADR-005)", () => {
  assert.equal(contract.paths["/v1/auth/login"], undefined);
  assert.deepEqual(Object.keys(schemas).filter((name) => "password" in schemas[name].properties), ["OrganizationCreate"]);
});

test("request schemas match the contract", () => {
  for (const [name, schema] of Object.entries(schemas)) assert.deepEqual(schema, contract.components.schemas[name], name);
});

test("GET /v1/me returns only fields in the contract", async () => {
  const world = await startWorld();
  try {
    await world.signUp(delta);
    const { json } = await world.call("GET", "/v1/me", { token: await world.signIn(delta) });
    const { Me, PublicUser } = contract.components.schemas;
    const within = (value, properties) => Object.keys(value).forEach((key) => assert.ok(key in properties, key));
    within(json, Me.properties);
    within(json.user, PublicUser.properties);
    within(json.memberships[0], Me.properties.memberships.items.properties);
    assert.deepEqual(json.memberships.map(({ orgName, role }) => ({ orgName, role })), [{ orgName: "Delta Foods", role: "owner" }]);
  } finally {
    await world.close();
  }
});

test("raw SQL, raw HTTP and role checks stay in their own folders", async () => {
  const src = new URL("../../src/", import.meta.url);
  const rules = [
    [/from "pg"|\.query\(/, /^db\//],
    [/\bfetch\(|from "(?:undici|axios|(?:node:)?https?)"/, /^http\//],
    [/from "@redis\//, /^ratelimit\//],
    [/role\s*[!=]==?/, /^auth\/middleware\.js$/],
  ];
  const files = (await readdir(src, { recursive: true })).map((f) => f.replaceAll("\\", "/")).filter((f) => f.endsWith(".js") && !f.endsWith(".test.js"));
  for (const file of files) {
    const code = await readFile(new URL(file, src), "utf8");
    for (const [pattern, home] of rules) if (!home.test(file)) assert.doesNotMatch(code, pattern, file);
  }
});
