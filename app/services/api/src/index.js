// Entry point: reads the configuration, connects the parts, and listens.
import { createApp } from "./app.js";
import { createApiTokens } from "./auth/api-tokens.js";
import { createKeycloak } from "./auth/keycloak.js";
import { createStaffTokenVerifier } from "./auth/staff-tokens.js";
import { createTokenVerifier } from "./auth/tokens.js";
import { signInWays } from "./auth/ways.js";
import { loadConfig } from "./config.js";
import { createDatabase } from "./db/database.js";
import { createPaymentEvents } from "./db/payment-events.js";
import { createPool } from "./db/pool.js";
import { createFileStore } from "./files/store.js";
import { createPublicClient, createSafeClient } from "./http/safe-client.js";
import { createPublisher } from "./jobs/publisher.js";
import { log } from "./log.js";
import { createMailer } from "./mail/mailer.js";
import { createProvider } from "./payments/provider.js";
import { createReconciliationWatchdog } from "./payments/watchdog.js";
import { createRedisStore } from "./ratelimit/redis-store.js";

const config = loadConfig();
const version = process.env.DUEBIRD_VERSION || "dev";
const environment = process.env.DUEBIRD_ENV || "local";

const pool = createPool(config.databaseUrl);
const paymentsPool = createPool(config.paymentsDatabaseUrl);
const database = createDatabase(pool);
const keycloakHttp = createSafeClient({ allowedOrigins: [config.keycloak.url], internal: true });
// Only the mock may live on a private address without TLS (ADR-009).
const providerHttp = createSafeClient({ allowedOrigins: [config.payments.url], internal: config.payments.isMock });
const filesHttp = createSafeClient({ allowedOrigins: [config.files.url], internal: true });
const rateLimitStore = createRedisStore(config.redisUrl);
const jobs = createPublisher(config.jobsRedisUrl);
const apiTokens = createApiTokens({ ...config.apiTokens, audience: config.keycloak.audience });

const verifyToken = createTokenVerifier(config.keycloak, keycloakHttp, apiTokens);

const app = createApp({
  database,
  paymentEvents: createPaymentEvents(paymentsPool),
  webhookSecrets: config.payments.webhookSecrets,
  provider: createProvider(config.payments, providerHttp),
  files: createFileStore(config.files, filesHttp),
  jobs,
  keycloak: createKeycloak(config.keycloak, keycloakHttp),
  verifyToken,
  apiTokens,
  sessionStore: rateLimitStore, // the same instance (ADR-004)
  signInWays: signInWays(config, { verifyToken, verifyStaffToken: createStaffTokenVerifier(config.keycloak, keycloakHttp) }),
  appUrl: config.appUrl,
  staffEmailDomain: config.keycloak.staff.emailDomain,
  mailer: createMailer(config.mail),
  publicHttp: createPublicClient(),
  webhookSigningKey: config.webhookSigningKey,
  ssoIssuer: config.keycloak.sso.issuer,
  rateLimitStore,
  trustedProxies: config.trustedProxies,
  version,
  environment,
});

const server = app.listen(config.port, () =>
  console.log(`duebird-api listening on ${config.port} (${environment}, ${version})`));

const stopWatchdog = createReconciliationWatchdog({ database, log }).start();

// Finish open requests when Kubernetes replaces the pod.
process.on("SIGTERM", () => server.close(() => {
  stopWatchdog();
  rateLimitStore.close();
  jobs.close();
  pool.end();
  paymentsPool.end();
}));
