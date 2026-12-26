// All configuration comes from the environment (in the cluster: the
// `duebird-app` secret plus plain values from the Helm chart). A missing value
// stops the process at start; there are no default credentials.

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

export function loadConfig(env = process.env) {
  const required = reader(env);
  const keycloakUrl = required("KEYCLOAK_URL").replace(/\/+$/, "");
  const realm = required("KEYCLOAK_REALM");
  return {
    port: Number(env.PORT || 8080),
    databaseUrl: withPassword(required("DATABASE_URL"), required("DATABASE_PASSWORD")),
    redisUrl: withPassword(required("REDIS_URL"), required("REDIS_PASSWORD")),
    // Addresses or subnets of the edge proxy, comma-separated. Only these may
    // name the client in X-Forwarded-For; when empty, the header is ignored.
    trustedProxies: (env.TRUSTED_PROXIES || "").split(",").map((entry) => entry.trim()).filter(Boolean),
    keycloak: {
      url: keycloakUrl,
      realm,
      // Differs from `url` once Keycloak is given a public hostname.
      issuer: env.KEYCLOAK_ISSUER || `${keycloakUrl}/realms/${realm}`,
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
