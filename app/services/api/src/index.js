// Entry point: reads the configuration, connects the parts, and listens.
import { createApp } from "./app.js";
import { createKeycloak } from "./auth/keycloak.js";
import { createTokenVerifier } from "./auth/tokens.js";
import { loadConfig } from "./config.js";
import { createDatabase } from "./db/database.js";
import { createPool } from "./db/pool.js";
import { createPublicClient, createSafeClient } from "./http/safe-client.js";
import { createMailer } from "./mail/mailer.js";
import { createRedisStore } from "./ratelimit/redis-store.js";

const config = loadConfig();
const version = process.env.DUEBIRD_VERSION || "dev";
const environment = process.env.DUEBIRD_ENV || "local";

const pool = createPool(config.databaseUrl);
const keycloakHttp = createSafeClient({ allowedOrigins: [config.keycloak.url], internal: true });
const rateLimitStore = createRedisStore(config.redisUrl);

const app = createApp({
  database: createDatabase(pool),
  keycloak: createKeycloak(config.keycloak, keycloakHttp),
  verifyToken: createTokenVerifier(config.keycloak, keycloakHttp),
  mailer: createMailer(config.mail),
  publicHttp: createPublicClient(),
  ssoIssuer: config.keycloak.sso.issuer,
  rateLimitStore,
  trustedProxies: config.trustedProxies,
  version,
  environment,
});

const server = app.listen(config.port, () =>
  console.log(`duebird-api listening on ${config.port} (${environment}, ${version})`));

// Finish open requests when Kubernetes replaces the pod.
process.on("SIGTERM", () => server.close(() => {
  rateLimitStore.close();
  pool.end();
}));
