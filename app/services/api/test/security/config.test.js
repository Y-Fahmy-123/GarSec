// Settings that would quietly switch a protection off stop the start instead.
import { test } from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { loadConfig } from "../../src/config.js";

const keyOf = (type, options) => generateKeyPairSync(type, options).privateKey.export({ type: "pkcs8", format: "der" }).toString("base64");

const env = {
  DATABASE_URL: "postgres://duebird_api@postgres/duebird", DATABASE_PASSWORD: "x", REDIS_URL: "redis://duebird_api@redis", REDIS_PASSWORD: "x",
  KEYCLOAK_URL: "http://keycloak:8080", KEYCLOAK_REALM: "duebird", KEYCLOAK_SSO_REALM: "duebird-sso", KEYCLOAK_AUDIENCE: "duebird-api",
  KEYCLOAK_ISSUER: "https://auth.duebird.test/realms/duebird", KEYCLOAK_ADMIN_CLIENT_ID: "duebird-provisioner", KEYCLOAK_ADMIN_CLIENT_SECRET: "x",
  PAYMENTS_DATABASE_URL: "postgres://duebird_payments@postgres/duebird", PAYMENTS_DATABASE_PASSWORD: "x",
  JOBS_REDIS_URL: "redis://duebird_api@redis-jobs", JOBS_REDIS_PASSWORD: "x",
  PAYMENT_PROVIDER_URL: "https://api.provider.test", PAYMENT_CHECKOUT_URL: "https://checkout.provider.test", PAYMENT_CHECKOUT_KEY: "x",
  FILES_URL: "http://files:9000", FILES_PUBLIC_URL: "https://files.duebird.test", FILES_BUCKET: "duebird", FILES_PASSWORD: "x",
  PAYMENT_WEBHOOK_SECRETS: `${"a".repeat(32)}, ${"b".repeat(32)}`,
  API_URL: "https://api.duebird.test", API_TOKEN_SIGNING_KEY: keyOf("rsa", { modulusLength: 2048 }),
  API_URL: "https://api.duebird.test", KEYCLOAK_STAFF_REALM: "duebird-staff", KEYCLOAK_WEB_CLIENT_SECRET: "x", KEYCLOAK_STAFF_CLIENT_SECRET: "x", STAFF_EMAIL_DOMAIN: "duebird.test",
  WEBHOOK_SIGNING_KEY: "k".repeat(32), APP_URL: "https://app.duebird.test", SMTP_HOST: "mailpit", SMTP_PORT: "1025", SMTP_FROM: "no-reply@duebird.test",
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

test("the API doesn't start with the key that reads payments, a short webhook secret, or plain HTTP to a real provider", () => {
  assert.equal(loadConfig(env).payments.webhookSecrets.length, 2);
  for (const [change, message] of [
    [{ PAYMENT_PROVIDER_KEY: "x" }, /worker-money/], [{ PAYMENT_WEBHOOK_SECRETS: "short" }, /PAYMENT_WEBHOOK_SECRETS/],
    [{ PAYMENT_WEBHOOK_SECRETS: `${"a".repeat(32)},b` }, /PAYMENT_WEBHOOK_SECRETS/], [{ WEBHOOK_SIGNING_KEY: "short" }, /WEBHOOK_SIGNING_KEY/], [{ PAYMENT_PROVIDER_URL: "http://mock:8080" }, /https/],
  ]) assert.throws(() => loadConfig({ ...env, ...change }), message);
  assert.equal(loadConfig({ ...env, PAYMENT_PROVIDER_URL: "http://mock:8080", PAYMENT_PROVIDER_IS_MOCK: "true" }).payments.isMock, true);
});

test("the key that signs API tokens has to be a strong RSA key, and an error doesn't quote it", () => {
  assert.equal(loadConfig(env).apiTokens.issuer, "https://api.duebird.test");
  for (const API_TOKEN_SIGNING_KEY of ["not a key", keyOf("rsa", { modulusLength: 1024 }), keyOf("ec", { namedCurve: "P-256" }), Buffer.alloc(48, 1).toString("base64")]) {
    assert.throws(() => loadConfig({ ...env, API_TOKEN_SIGNING_KEY }), (error) =>
      /API_TOKEN_SIGNING_KEY/.test(error.message) && !`${error.stack}${error.cause}`.includes(API_TOKEN_SIGNING_KEY));
  }
});

test("the web app is one exact origin, and staff have a realm of their own (SC-WEB-1.1, ADR-005)", () => {
  assert.equal(loadConfig(env).appUrl, "https://app.duebird.test");
  for (const APP_URL of ["*", "https://*.duebird.test", "https://app.duebird.test/app", "app.duebird.test", "null", "https://app.duebird.test,https://evil.test"]) {
    assert.throws(() => loadConfig({ ...env, APP_URL }), /APP_URL/, APP_URL);
  }
  for (const KEYCLOAK_STAFF_REALM of ["duebird", "duebird-sso"]) assert.throws(() => loadConfig({ ...env, KEYCLOAK_STAFF_REALM }), /realm of their own/);
  for (const STAFF_EMAIL_DOMAIN of ["@duebird.test", "test", "*", "a b.test"]) assert.throws(() => loadConfig({ ...env, STAFF_EMAIL_DOMAIN }), /STAFF_EMAIL_DOMAIN/, STAFF_EMAIL_DOMAIN);
});
