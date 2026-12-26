import { randomUUID } from "node:crypto";
import express from "express";
import { createAuthenticate } from "./auth/middleware.js";
import { validateBody } from "./contract.js";
import { ApiError, badRequest, unavailable } from "./errors.js";
import { OutboundError } from "./http/safe-client.js";
import { describeError, log as defaultLog } from "./log.js";
import { createOrganizationService } from "./organizations/create-organization.js";
import { createRateLimiter } from "./ratelimit/limiter.js";

const handle = (handler) => (req, res, next) => handler(req, res).catch(next);

// Routes are matched exactly: case and trailing slash count (SC-X.15).
export function createApp({
  database, keycloak, verifyToken, rateLimitStore, trustedProxies = [],
  log = defaultLog, version = "dev", environment = "local",
} = {}) {
  const app = express();
  app.disable("x-powered-by");
  app.enable("case sensitive routing");
  app.enable("strict routing");
  app.set("trust proxy", trustedProxies);

  const authenticate = createAuthenticate({ verifyToken, database, log });
  const limit = createRateLimiter({ store: rateLimitStore, log });
  const createOrganization = createOrganizationService({ database, keycloak, log });

  app.use((req, res, next) => {
    req.id = randomUUID();
    res.set("x-request-id", req.id);
    next();
  });

  // Liveness/readiness for Kubernetes.
  app.get("/healthz", (_req, res) => res.json({ status: "ok" }));

  // Proves which build is actually running in a namespace.
  app.get("/", (_req, res) => res.json({ service: "duebird-api", version, environment }));

  const json = express.json({ limit: "16kb" });
  app.use("/v1", (_req, res, next) => {
    res.set("cache-control", "no-store");
    next();
  });

  // Each route's first step is the limit for its x-rate-limit-class. The hourly
  // signup limit comes after validation, so typing mistakes don't use it up.
  app.post("/v1/organizations", limit("public-auth"), json, validateBody("OrganizationCreate"), limit("signup"),
    handle(async (req, res) => {
      await createOrganization(req.body, req.id);
      res.status(202).end();
    }));

  app.get("/v1/me", limit("standard"), authenticate, handle(async (req, res) => {
    const { user, organization } = await database.withOrganization(req.caller, async (repositories) => ({
      user: await repositories.users.findById(req.caller.userId),
      organization: await repositories.organization.get(),
    }));
    res.json({
      user: { id: user.publicId, displayName: user.displayName },
      email: user.email,
      memberships: [{ orgId: organization.publicId, orgName: organization.name, role: user.role }],
    });
  }));

  app.use((_req, _res, next) => next(new ApiError(404, "not_found", "Not found.")));

  // The only place an error becomes a response (SC-X.7).
  app.use((error, req, res, _next) => {
    let answer = error;
    if (error instanceof OutboundError) answer = unavailable(error);
    // Express and its body parser mark client mistakes with a 4xx status.
    else if (!(error instanceof ApiError) && error?.status >= 400 && error.status < 500) answer = badRequest();
    else if (!(error instanceof ApiError)) answer = new ApiError(500, "internal", "Something went wrong.");
    if (answer.status >= 500) log("request.failed", { requestId: req.id, ...describeError(answer.cause ?? error) });
    res.status(answer.status).json({ code: answer.code, message: answer.message, requestId: req.id });
  });

  return app;
}
