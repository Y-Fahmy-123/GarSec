// All configuration comes from the environment (in the cluster: the
// `duebird-app` secret plus plain values from the Helm chart). A missing value
// stops the process at start; there are no default credentials.

import { isIP } from "node:net";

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

export function loadConfig(env = process.env) {
  const required = reader(env);
  const keycloakUrl = required("KEYCLOAK_URL").replace(/\/+$/, "");
  const realm = required("KEYCLOAK_REALM");
  const ssoRealm = required("KEYCLOAK_SSO_REALM");
  // The address tokens name. Differs from `url` once Keycloak has a public hostname.
  const issuer = env.KEYCLOAK_ISSUER || `${keycloakUrl}/realms/${realm}`;
  if (!issuer.endsWith(`/realms/${realm}`)) throw new Error("KEYCLOAK_ISSUER must end in /realms/ and KEYCLOAK_REALM");
  const appUrl = required("APP_URL").replace(/\/+$/, "");
  return {
    port: Number(env.PORT || 8080),
    databaseUrl: withPassword(required("DATABASE_URL"), required("DATABASE_PASSWORD")),
    redisUrl: withPassword(required("REDIS_URL"), required("REDIS_PASSWORD")),
    // Addresses or subnets of the edge proxy, comma-separated. Only these may
    // name the client in X-Forwarded-For; when empty, the header is ignored.
    trustedProxies: trustedProxies(env.TRUSTED_PROXIES),
    mail: { host: required("SMTP_HOST"), port: Number(required("SMTP_PORT")), from: required("SMTP_FROM"), appUrl },
    keycloak: {
      url: keycloakUrl,
      appUrl,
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
