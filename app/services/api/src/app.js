import { randomUUID } from "node:crypto";
import express from "express";
import { createCallerResolver } from "./auth/callers.js";
import { createAuth } from "./auth/middleware.js";
import { validateBody, validatePath } from "./contract.js";
import { ApiError, badRequest, notFound, unavailable } from "./errors.js";
import { OutboundError } from "./http/safe-client.js";
import { describeError, log as defaultLog } from "./log.js";
import { createMembers } from "./organizations/members.js";
import { createSignup } from "./organizations/signup.js";
import { createRateLimiter } from "./ratelimit/limiter.js";
import { createDomains } from "./sso/domains.js";
import { createSsoSettings } from "./sso/settings.js";

const handle = (handler) => (req, res, next) => handler(req, res).catch(next);

// Routes are matched exactly: case and trailing slash count (SC-X.15).
export function createApp({
  database, keycloak, verifyToken, mailer, publicHttp, resolveTxt, ssoIssuer, rateLimitStore, trustedProxies = [],
  log = defaultLog, version = "dev", environment = "local",
} = {}) {
  const app = express();
  app.disable("x-powered-by");
  app.enable("case sensitive routing");
  app.enable("strict routing");
  app.set("trust proxy", trustedProxies);

  // Owners hear about security changes (SC-AUTH-3.5). Sent after the change.
  function notifyOwners(membership, change, requestId) {
    database.withOrganization(membership, ({ members }) => members.ownerEmails())
      .then((emails) => Promise.all(emails.map((email) =>
        mailer.ownerNotice({ email, organizationName: membership.organizationName, change }))))
      .catch((error) => log("org.owner_notice_failed", { requestId, ...describeError(error) }));
  }

  const domains = createDomains({ database, notifyOwners, log, resolveTxt });
  const sso = createSsoSettings({ database, keycloak, publicHttp, ssoIssuer, notifyOwners, log });
  const signup = createSignup({ database, keycloak, mailer, log });
  const members = createMembers({ database, keycloak, mailer, notifyOwners, log });
  const { identify, authenticate, authorize, authorizeGrant } = createAuth({
    verifyToken, resolveCaller: createCallerResolver({ database, domains }), log,
  });
  const { limit, limitOrganization, limitToken, withinEmailLimit } = createRateLimiter({ store: rateLimitStore, log });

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

  // Every route starts with the limit for its x-rate-limit-class. Limits that
  // count something in the body come after validation, so typing mistakes don't
  // use them up.
  const signedIn = [identify, limit("standard"), authenticate];
  const inOrganization = (operation) => [...signedIn, authorize(operation), validatePath];
  const sensitive = (operation) => [...inOrganization(operation), limitOrganization("sensitive")];
  const actor = (req) => req.caller.user.publicId;

  app.post("/v1/signup", limit("public-auth"), json, validateBody("SignupRequest"), limit("signup"), handle(async (req, res) => {
    // Refused silently, so the answer is the same for every address.
    if (await withinEmailLimit(req, req.body.email.toLowerCase())) await signup.request(req.body, req.id);
    res.status(202).end();
  }));
  app.post("/v1/signup/verify", limit("public-auth"), json, validateBody("LinkToken"), limitToken, handle(async (req, res) => {
    const { publicId, name, createdAt } = await signup.verify(req.body, req.id);
    res.status(201).json({ id: publicId, name, createdAt });
  }));

  app.get("/v1/me", ...signedIn, handle(async (req, res) => res.json(members.describe(req.caller))));

  app.get("/v1/orgs/:orgId", ...inOrganization("getOrg"), handle(async (req, res) => {
    const { publicId, name, createdAt } = await database.withOrganization(req.membership, ({ organization }) => organization.get());
    res.json({ id: publicId, name, createdAt });
  }));

  app.get("/v1/orgs/:orgId/members", ...inOrganization("listMembers"), handle(async (req, res) => {
    res.json(await members.list(req));
  }));
  app.patch("/v1/orgs/:orgId/members/:memberId", ...sensitive("updateMember"), json, validateBody("MemberUpdate"), authorizeGrant,
    handle(async (req, res) => {
      res.json(await members.changeRole({ membership: req.membership, memberId: req.params.memberId, ...req.body, actor: actor(req) }, req.id));
    }));
  app.delete("/v1/orgs/:orgId/members/:memberId", ...sensitive("removeMember"), handle(async (req, res) => {
    await members.remove({ membership: req.membership, memberId: req.params.memberId, actor: actor(req) }, req.id);
    res.status(204).end();
  }));

  app.post("/v1/orgs/:orgId/invites", ...sensitive("createInvite"), json, validateBody("InviteCreate"), authorizeGrant,
    handle(async (req, res) => {
      res.status(201).json(await members.invite({ membership: req.membership, ...req.body, inviter: req.caller.user }, req.id));
    }));
  app.post("/v1/invites/accept", limit("public-auth"), identify, authenticate, json, validateBody("LinkToken"), limitToken,
    handle(async (req, res) => {
      res.json(await members.accept({ caller: req.caller, token: req.body.token }, req.id));
    }));

  app.get("/v1/orgs/:orgId/sso", ...inOrganization("getSso"), handle(async (req, res) => res.json(await sso.get(req))));
  app.put("/v1/orgs/:orgId/sso", ...sensitive("putSso"), json, validateBody("SsoConfigUpdate"), handle(async (req, res) => {
    res.json(await sso.save({ membership: req.membership, settings: req.body, actor: actor(req) }, req.id));
  }));
  app.post("/v1/orgs/:orgId/sso/domains", ...sensitive("addSsoDomain"), json, validateBody("SsoDomainCreate"), handle(async (req, res) => {
    res.status(201).json(await domains.add({ membership: req.membership, domain: req.body.domain, actor: actor(req) }, req.id));
  }));
  app.post("/v1/orgs/:orgId/sso/domains/:domainId/verify", ...sensitive("verifySsoDomain"), handle(async (req, res) => {
    res.json(await domains.verify({ membership: req.membership, domainId: req.params.domainId, actor: actor(req) }, req.id));
  }));

  app.use((_req, _res, next) => next(notFound()));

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
