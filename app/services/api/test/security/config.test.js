// Settings that would quietly switch a protection off stop the start instead.
import { test } from "node:test";
import assert from "node:assert/strict";
import { loadConfig } from "../../src/config.js";

const env = {
  DATABASE_URL: "postgres://duebird_api@postgres/duebird", DATABASE_PASSWORD: "x", REDIS_URL: "redis://duebird_api@redis", REDIS_PASSWORD: "x",
  KEYCLOAK_URL: "http://keycloak:8080", KEYCLOAK_REALM: "duebird", KEYCLOAK_SSO_REALM: "duebird-sso", KEYCLOAK_AUDIENCE: "duebird-api",
  KEYCLOAK_ISSUER: "https://auth.duebird.test/realms/duebird", KEYCLOAK_ADMIN_CLIENT_ID: "duebird-provisioner", KEYCLOAK_ADMIN_CLIENT_SECRET: "x",
  APP_URL: "https://app.duebird.test", SMTP_HOST: "mailpit", SMTP_PORT: "1025", SMTP_FROM: "no-reply@duebird.test",
};

test("trusted proxies are read from the environment", () => {
  assert.deepEqual(loadConfig(env).trustedProxies, []);
  assert.deepEqual(loadConfig({ ...env, TRUSTED_PROXIES: "10.244.0.7, 10.96.0.0/16,fd00::1" }).trustedProxies, ["10.244.0.7", "10.96.0.0/16", "fd00::1"]);
});

test("a proxy list that trusts everyone, or makes no sense, stops the start", () => {
  for (const TRUSTED_PROXIES of ["0.0.0.0/0", "::/0", "0.0.0.0/1", "true", "1", "caddy", "10.0.0.0/33", "10.0.0.1/", "10.0.0.1/8/8"]) {
    assert.throws(() => loadConfig({ ...env, TRUSTED_PROXIES }), /TRUSTED_PROXIES/, TRUSTED_PROXIES);
  }
});

test("both realms' issuers use the public address", () => {
  const { direct, sso } = loadConfig(env).keycloak;
  assert.deepEqual([direct.issuer, sso.issuer], ["https://auth.duebird.test/realms/duebird", "https://auth.duebird.test/realms/duebird-sso"]);
  assert.throws(() => loadConfig({ ...env, KEYCLOAK_ISSUER: "https://auth.duebird.test/realms/other" }), /KEYCLOAK_ISSUER/);
});

test("every other setting is required", () => {
  for (const name of Object.keys(env).filter((key) => key !== "KEYCLOAK_ISSUER")) {
    assert.throws(() => loadConfig({ ...env, [name]: "" }), new RegExp(name));
  }
});
