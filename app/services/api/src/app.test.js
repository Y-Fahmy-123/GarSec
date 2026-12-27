// Foundation smoke tests. S1 adds the security unit tests from the P2 test plan.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createApp } from "./app.js";

const app = createApp();

function start() {
  return new Promise((resolve) => {
    const server = app.listen(0, () => resolve(server));
  });
}

test("GET /healthz is ok", async () => {
  const server = await start();
  const { port } = server.address();
  const res = await fetch(`http://127.0.0.1:${port}/healthz`);
  assert.equal(res.status, 200);
  assert.equal((await res.json()).status, "ok");
  server.close();
});

test("GET / reports the running build", async () => {
  const server = await start();
  const { port } = server.address();
  const res = await fetch(`http://127.0.0.1:${port}/`);
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.service, "duebird-api");
  server.close();
});

test("no x-powered-by header leaks the stack", async () => {
  const server = await start();
  const { port } = server.address();
  const res = await fetch(`http://127.0.0.1:${port}/healthz`);
  assert.equal(res.headers.get("x-powered-by"), null);
  server.close();
});
