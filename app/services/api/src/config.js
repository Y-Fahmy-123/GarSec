// All configuration comes from the environment (in the cluster: the
// `duebird-app` secret plus plain values from the Helm chart). A missing value
// stops the process at start; there are no default credentials.

import { isIP } from "node:net";
import { readSigningKey } from "./auth/api-tokens.js";

function reader(env) {
  return (name) => {
    const value = env[name];
    if (!value) throw new Error(`missing required environment variable ${name}`);
    return value;
  };
}

// The URL names the host and the user; the password arrives separately so it
// can come straight from the secret without being spliced into a URL by hand.
function withPassword(url, password) {
  const parsed = new URL(url);
  if (parsed.password) throw new Error("put the password in its own variable, not in the URL");
  parsed.password = encodeURIComponent(password);
  return parsed.toString();
}

// Whatever is listed here can claim to be any client, so a list that covers
// everyone, or that can't be read, stops the start instead of switching the
// per-address limits off.
function trustedProxies(value = "") {
  const entries = value.split(",").map((entry) => entry.trim()).filter(Boolean);
  for (const entry of entries) {
    const [address, prefix, ...rest] = entry.split("/");
    const version = isIP(address);
    const bits = prefix === undefined ? null : Number(prefix);
    const valid = version && rest.length === 0
      && (bits === null || (Number.isInteger(bits) && bits >= 8 && bits <= (version === 4 ? 32 : 128)));
    if (!valid) throw new Error("TRUSTED_PROXIES must list the proxy's addresses or subnets (/8 or smaller)");
  }
  return entries;
}

// The payment provider. This service never gets the key that reads payments
// (SC-X.18), so finding it here is a mistake that stops the start.
function payments(env, required, appUrl) {
  if (env.PAYMENT_PROVIDER_KEY) throw new Error("PAYMENT_PROVIDER_KEY belongs to worker-money only");
  const url = new URL(required("PAYMENT_PROVIDER_URL"));
  const isMock = env.PAYMENT_PROVIDER_IS_MOCK === "true";
  if (!isMock && url.protocol !== "https:") throw new Error("PAYMENT_PROVIDER_URL must be https, except for the mock");
  // Two while the secret is being changed, so no event is lost (ADR-001).
  const webhookSecrets = required("PAYMENT_WEBHOOK_SECRETS").split(",").map((secret) => secret.trim()).filter(Boolean);
  if (webhookSecrets.length === 0 || webhookSecrets.some((secret) => secret.length < 32)) {
    throw new Error("PAYMENT_WEBHOOK_SECRETS needs at least 32 characters each");
  }
  return {
    url: url.origin,
    isMock,
    checkoutKey: required("PAYMENT_CHECKOUT_KEY"),
    checkoutOrigin: new URL(required("PAYMENT_CHECKOUT_URL")).origin, // the page payers are sent to
    payUrl: (env.PAY_URL || appUrl).replace(/\/+$/, ""),
    webhookSecrets,
  };
}

// Every endpoint's signing secret is made from it, here and in worker-general.
function webhookKey(key) {
  if (key.length < 32) throw new Error("WEBHOOK_SIGNING_KEY needs at least 32 characters");
  return key;
}

export function loadConfig(env = process.env) {
  const required = reader(env);
  const keycloakUrl = required("KEYCLOAK_URL").replace(/\/+$/, "");
  const realm = required("KEYCLOAK_REALM");
  const ssoRealm = required("KEYCLOAK_SSO_REALM");
  // The address tokens name. Differs from `url` once Keycloak has a public hostname.
  const issuer = env.KEYCLOAK_ISSUER || `${keycloakUrl}/realms/${realm}`;
  if (!issuer.endsWith(`/realms/${realm}`)) throw new Error("KEYCLOAK_ISSUER must end in /realms/ and KEYCLOAK_REALM");
  const appUrl = required("APP_URL").replace(/\/+$/, "");
  // Exactly one origin may use the API with a cookie (SC-WEB-1.1), so it can't be a pattern
  // or carry a path.
  if (!/^https?:\/\/[a-z0-9.-]+(?::\d+)?$/.test(appUrl)) throw new Error("APP_URL must be an origin, such as https://app.duebird.test");
  const apiUrl = new URL(required("API_URL")).origin;
  const staffRealm = required("KEYCLOAK_STAFF_REALM");
  const staffIssuer = `${issuer.slice(0, -realm.length)}${staffRealm}`;
  const staffEmailDomain = required("STAFF_EMAIL_DOMAIN").toLowerCase();
  if (!/^[a-z0-9.-]+\.[a-z]+$/.test(staffEmailDomain)) throw new Error("STAFF_EMAIL_DOMAIN must be a domain, such as duebird.test");
  if (new Set([realm, ssoRealm, staffRealm]).size !== 3) throw new Error("customers, single sign-on and staff each need a realm of their own");
  return {
    port: Number(env.PORT || 8080),
    databaseUrl: withPassword(required("DATABASE_URL"), required("DATABASE_PASSWORD")),
    // For the payment event handler alone: its role records payments.
    paymentsDatabaseUrl: withPassword(required("PAYMENTS_DATABASE_URL"), required("PAYMENTS_DATABASE_PASSWORD")),
    redisUrl: withPassword(required("REDIS_URL"), required("REDIS_PASSWORD")),
    jobsRedisUrl: withPassword(required("JOBS_REDIS_URL"), required("JOBS_REDIS_PASSWORD")),
    payments: payments(env, required, appUrl),
    files: {
      url: new URL(required("FILES_URL")).origin, publicUrl: new URL(required("FILES_PUBLIC_URL")).origin, bucket: required("FILES_BUCKET"),
      accessKey: "duebird-api", secretKey: required("FILES_PASSWORD"),
    },
    // This API's own address, which the tokens it signs name as their issuer.
    apiTokens: { issuer: apiUrl, signingKey: readSigningKey(required("API_TOKEN_SIGNING_KEY")) },
    webhookSigningKey: webhookKey(required("WEBHOOK_SIGNING_KEY")),
    // Addresses or subnets of the edge proxy, comma-separated. Only these may
    // name the client in X-Forwarded-For; when empty, the header is ignored.
    trustedProxies: trustedProxies(env.TRUSTED_PROXIES),
    mail: { host: required("SMTP_HOST"), port: Number(required("SMTP_PORT")), from: required("SMTP_FROM"), appUrl },
    appUrl,
    apiUrl,
    // The clients that sign people in with a browser (auth/sign-in.js).
    signIn: {
      memberSecret: required("KEYCLOAK_WEB_CLIENT_SECRET"),
      staffSecret: required("KEYCLOAK_STAFF_CLIENT_SECRET"),
    },
    keycloak: {
      url: keycloakUrl,
      appUrl,
      staff: { realm: staffRealm, issuer: staffIssuer, audience: "duebird-admin", emailDomain: staffEmailDomain },
      direct: { realm, issuer },
      sso: { realm: ssoRealm, issuer: `${issuer.slice(0, -realm.length)}${ssoRealm}` },
      audience: required("KEYCLOAK_AUDIENCE"),
      adminClientId: required("KEYCLOAK_ADMIN_CLIENT_ID"),
      adminClientSecret: required("KEYCLOAK_ADMIN_CLIENT_SECRET"),
    },
  };
}

// Migrations run as the table owner, in a separate process. The API itself
// never sees this credential (spike 1: RLS doesn't apply to a table's owner).
export function loadMigrationConfig(env = process.env) {
  const required = reader(env);
  return {
    databaseUrl: withPassword(required("MIGRATION_DATABASE_URL"), required("MIGRATION_DATABASE_PASSWORD")),
  };
}

// The file store's setup runs in its own process too. Neither the API nor the
// worker ever sees the administrator's password.
export function loadFilesSetupConfig(env = process.env) {
  const required = reader(env);
  return {
    url: new URL(required("FILES_URL")).origin, bucket: required("FILES_BUCKET"),
    adminUser: required("FILES_ADMIN_USER"), adminPassword: required("FILES_ADMIN_PASSWORD"),
    passwords: { "duebird-api": required("FILES_API_PASSWORD"), "duebird-worker": required("FILES_WORKER_PASSWORD") },
  };
}
