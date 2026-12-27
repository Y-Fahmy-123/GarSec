// What the outside can reach, and the headers of every kind of answer. TC-ADM-1.1 and 1.3
// for the edge, TC-WEB-1.2, TC-X.15 (T-TEN-03, 07, 42, T-STF-02, 04, 10, 16).
import { before, test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import https from "node:https";
import { setTimeout as sleep } from "node:timers/promises";

const [PUBLIC, STAFF] = [8080, 9090];
// Sends the path exactly as given, which fetch wouldn't.
function get(host, path, { port = PUBLIC, method = "GET", headers = {}, target = "edge", body } = {}) {
  const secure = target === "edge-tls";
  return new Promise((resolve, reject) => {
    const req = (secure ? https : http).request({ host: target, servername: host, port, path, method, headers: { host, ...headers }, rejectUnauthorized: false, timeout: 3_000 }, async (res) => {
      let text = "";
      for await (const chunk of res) text += chunk;
      resolve({ status: res.statusCode, headers: res.headers, text, json: text.startsWith("{") ? JSON.parse(text) : undefined });
    });
    req.on("timeout", () => req.destroy(new Error("timeout"))).on("error", reject).end(body);
  });
}
const at = (name) => (path, options) => get(`${name}.duebird.test`, path, options);
const [app, pay, api, auth, files, checkout] = ["app", "pay", "api", "auth", "files", "checkout"].map(at);

before(async () => {
  for (const end = Date.now() + 20_000; Date.now() < end;) {
    const up = await Promise.all([api("/v1/x"), app("/", { target: "edge-tls" })]).then(([a, b]) => a.status === 200 && b.status === 200, () => false);
    if (up) return;
    await sleep(100);
  }
  throw new Error("the edge never came up");
});

const reached = ({ status, json }) => (status === 200 && json?.name) || status;

test("from outside, the API has its public part and nothing else (SC-ADM-1.1, second layer)", async () => {
  assert.equal(reached(await api("/v1/orgs/x?y=1")), "api"); // control
  for (const path of ["/", "/healthz", "/internal", "/internal/admin/orgs", "/internal/staff/sign-in", "/INTERNAL/admin/orgs", "/Internal/Admin", "//internal/admin/orgs", "/./internal/admin/orgs", "/v1/../internal/admin/orgs",
    "/v1/%2e%2e/internal/admin/orgs", "/v1/..%2finternal/admin/orgs", "/%69nternal/admin/orgs", "/v1/.%2e/internal/admin/orgs", "/v1//../internal/admin", "/metrics", "/v2/x"]) {
    const res = await api(path);
    // Refused here, or passed on as a path that the API has nothing at.
    if (reached(res) !== 404) assert.match(res.json.url, /^\/v1\//, path);
    else assert.equal(res.text, "", path);
  }
});

test("no header opens the staff door", async () => {
  for (const headers of [{ "x-forwarded-for": "127.0.0.1" }, { "x-real-ip": "10.0.0.1" }, { "x-forwarded-host": "api.duebird.test:9090" }, { "x-original-url": "/internal/admin/orgs" }, { host: "api.duebird.test:9090" }, { forwarded: "for=127.0.0.1" }]) {
    assert.equal((await api("/internal/admin/orgs", { headers })).status, 404, JSON.stringify(headers));
    assert.equal((await auth("/admin/", { headers: headers.host ? { host: "auth.duebird.test:9090" } : headers })).status, 404, JSON.stringify(headers));
  }
});

test("Keycloak's console, master realm, account pages and staff realm aren't on any public host (SC-ADM-1.3)", async () => {
  const hidden = ["/", "/admin", "/admin/", "/admin/master/console/", "/ADMIN/", "/admin/realms/duebird/users", "/realms/master", "/realms/master/protocol/openid-connect/auth", "/realms/master/protocol/openid-connect/token",
    "/realms/duebird/account", "/realms/duebird/account/", "/realms/duebird/account/credentials", "/realms/duebird-sso/account", "/realms/duebird-staff/protocol/openid-connect/auth", "/realms/duebird-staff/login-actions/authenticate",
    "/realms/duebird", "/realms/duebird/clients-registrations/openid-connect", "/realms/duebird/.well-known/openid-configuration", "/metrics", "/health", "/health/ready", "/js/keycloak.js",
    "/realms/duebird/protocol/openid-connect/../../../master/account", "/realms/duebird/../master/protocol/openid-connect/token", "/resources/../admin/", "/resources/%2e%2e/admin/", "/resources/..%2fadmin/", "//admin/", "/realms/duebird%2f..%2fmaster/protocol/openid-connect/auth",
    "/realms/duebird/protocol/openid-connect/userinfo", "/realms/duebird/protocol/openid-connect/registrations"];
  for (const host of [app, pay, api, auth, files, checkout]) {
    for (const path of hidden) {
      if (host === files) continue; // it goes to the file gateway, never to Keycloak
      const res = await host(path);
      assert.ok(res.status === 404 || (host === app && path === "/"), `${path}: ${res.status} ${res.text}`);
    }
  }
  for (const path of ["/admin/", "/realms/master"]) assert.equal(reached(await files(path)), "files");
  // Control: what customers need to sign in is there.
  for (const path of ["/realms/duebird/protocol/openid-connect/auth?client_id=duebird-web", "/realms/duebird-sso/protocol/openid-connect/token", "/realms/duebird/protocol/openid-connect/certs", "/realms/duebird/login-actions/authenticate?x=1",
    "/realms/duebird/login-actions/action-token?key=x", "/realms/duebird-sso/broker/org-0f8fad5b-d9cb-469f-a165-70867728950e/endpoint", "/realms/duebird-sso/broker/org-0f8fad5b-d9cb-469f-a165-70867728950e/endpoint/descriptor",
    "/realms/duebird/broker/google/endpoint", "/resources/abc12/login/keycloak.v2/css/styles.css"]) assert.equal(reached(await auth(path)), "keycloak", path);
});

test("the staff door has the back office, the staff page and Keycloak's console", async () => {
  const staff = { port: STAFF };
  assert.deepEqual([reached(await api("/internal/admin/orgs", staff)), reached(await api("/v1/me", staff)), reached(await auth("/admin/", staff)), reached(await auth("/realms/duebird-staff/protocol/openid-connect/auth", staff))], ["api", "api", "keycloak", "keycloak"]);
  assert.match((await app("/staff", staff)).text, /The customer can read this/); // T-STF-14
  assert.match((await app("/", staff)).text, /<title>Duebird<\/title>/);
  assert.equal((await api("/healthz", staff)).status, 404);
  for (const path of ["/staff", "/staff.js", "/staff.html", "/STAFF", "/staff/", "/../staff/staff.html", "/app/../staff/staff.js"]) assert.equal((await app(path)).status, 404, path);
});

test("the client's address comes from the connection, never from a header (T-TEN-04)", async () => {
  const { json } = await api("/v1/x", { headers: { "x-forwarded-for": "1.2.3.4" } });
  assert.ok(json.forwarded && !json.forwarded.includes("1.2.3.4"), json.forwarded);
});

test("the payer's host has the pages and the two parts of the API they need", async () => {
  for (const [path, title] of [["/pay", "Pay an invoice"], ["/report", "Report an invoice"], ["/pay/done", "Thank you"], ["/pay/cancelled", "Not paid"]]) assert.match((await pay(path)).text, new RegExp(`<title>${title}</title>`), path);
  for (const path of ["/pay.js", "/report.js", "/style.css"]) assert.equal((await pay(path)).status, 200, path);
  assert.deepEqual([reached(await pay(`/v1/pay/${"x".repeat(43)}`)), reached(await pay("/v1/abuse-reports", { method: "POST", body: "{}" }))], ["api", "api"]);
  for (const path of ["/", "/v1/me", "/v1/orgs/x", "/v1/signup", "/v1/auth/sign-in", "/internal/admin/orgs", "/app.js", "/staff", "/v1/abuse-reports/x", "/Caddyfile", "/etc/passwd", "/../../etc/caddy/Caddyfile"]) assert.equal((await pay(path)).status, 404, path);
});

test("the app's host has its page, and says where the API is", async () => {
  assert.equal((await app("/")).status, 200);
  assert.deepEqual((await app("/config.json")).json, { api: "https://api.duebird.test" });
  for (const path of ["/pay", "/v1/me", "/internal", "/.git/config"]) assert.equal((await app(path)).status, 404, path);
});

test("a host that nobody named gets nothing", async () => {
  for (const host of ["evil.test", "duebird.test", "localhost"]) assert.equal((await get(host, "/v1/me")).text, "", host);
});

test("every kind of answer has the security headers, and none says what runs here (SC-WEB-1.2)", async () => {
  const token = "x".repeat(43);
  const answers = {
    "the app": await app("/"), "its script": await app("/app.js"), "its settings": await app("/config.json"), "a page that isn't there": await app("/nothing"), "the pay page": await pay("/pay"), "the report page": await pay("/report"),
    "after paying": await pay("/pay/done"), "an answer of the API": await api("/v1/me"), "a payer's answer": await pay(`/v1/pay/${token}`), "what is refused": await api("/internal/admin"), "a sign-in page": await auth("/realms/duebird/protocol/openid-connect/auth"),
    "what Keycloak hides": await auth("/admin/"), "a download": await files("/duebird/x"), "a method that doesn't fit": await app("/", { method: "POST" }), "the staff page": await app("/staff", { port: STAFF }), "the staff API": await api("/internal/admin/orgs", { port: STAFF }),
    "over TLS": await app("/", { target: "edge-tls" }),
  };
  for (const [name, { headers }] of Object.entries(answers)) {
    assert.equal(headers["strict-transport-security"], "max-age=63072000; includeSubDomains", name);
    assert.deepEqual([headers["x-content-type-options"], headers["referrer-policy"]], ["nosniff", "no-referrer"], name);
    assert.deepEqual([headers.server, headers["x-powered-by"], headers.via], [undefined, undefined, undefined], name);
  }
  // The API, the file gateway and the mock provider have a policy of their own, which their tests check.
  for (const [name, { headers }] of Object.entries(answers).filter(([key]) => !["an answer of the API", "a payer's answer", "a download", "the staff API"].includes(key))) {
    assert.match(headers["content-security-policy"], /frame-ancestors 'none'/, name);
    assert.doesNotMatch(headers["content-security-policy"], /unsafe|\*|frame-ancestors 'self'/, name);
  }
});

test("pages run their own scripts only, and talk to the API only", async () => {
  const policy = async (answer) => Object.fromEntries((await answer).headers["content-security-policy"].split("; ").map((part) => [part.split(" ")[0], part.split(" ").slice(1).join(" ")]));
  for (const [page, connect] of [[app("/"), "https://api.duebird.test"], [pay("/pay"), "'self'"], [pay("/report"), "'self'"], [app("/staff", { port: STAFF }), "https://api.duebird.test"]]) {
    const found = await policy(page);
    assert.deepEqual([found["default-src"], found["script-src"], found["base-uri"], found["form-action"]], ["'none'", "'self'", "'none'", "'none'"]);
    // The app also fetches its settings from its own host.
    assert.equal(found["connect-src"].replace(/^'self' (?=h)/, ""), connect);
  }
});

test("no page has a script or style in it, or a way to turn text into HTML (T-STF-16)", async () => {
  const pages = [[app, "/"], [pay, "/pay"], [pay, "/report"], [pay, "/pay/done"], [pay, "/pay/cancelled"], [app, "/staff", { port: STAFF }]];
  for (const [host, path, options] of pages) {
    const { text } = await host(path, options);
    assert.doesNotMatch(text, /<script(?![^>]*\ssrc="\/)|<style|\sstyle=|\son\w+=|https?:\/\//i, path);
  }
  for (const [host, path, options] of [[app, "/app.js"], [pay, "/pay.js"], [pay, "/report.js"], [app, "/staff.js", { port: STAFF }]]) {
    const { text } = await host(path, options);
    assert.doesNotMatch(text, /innerHTML|outerHTML|insertAdjacent|document\.write|\beval\b|new Function|DOMParser|setHTML|srcdoc|createContextualFragment|localStorage|sessionStorage|document\.cookie/, path);
  }
});
