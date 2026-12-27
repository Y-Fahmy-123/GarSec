import { randomUUID } from "node:crypto";
import express from "express";
import { createApiKeys } from "./api-keys/keys.js";
import { createAccount } from "./account/account.js";
import { createCallerResolver } from "./auth/callers.js";
import { createAuth } from "./auth/middleware.js";
import { isApiToken } from "./auth/policy.js";
import { createSessions } from "./auth/sessions.js";
import { createSignIn } from "./auth/sign-in.js";
import { createValidator, refuseBody, requireIdempotencyKey, validateBody, validatePath, validateQuery } from "./contract.js";
import { createCustomers } from "./customers/customers.js";
import { ApiError, badRequest, notFound, unavailable } from "./errors.js";
import { createExports } from "./exports/exports.js";
import { createAttachments, MAX_UPLOAD_BYTES } from "./files/attachments.js";
import { createDocuments } from "./files/documents.js";
import { cors, securityHeaders } from "./http/headers.js";
import { OutboundError } from "./http/safe-client.js";
import { createCreditNotes } from "./invoices/credit-notes.js";
import { createInvoices } from "./invoices/invoices.js";
import { createSending } from "./invoices/sending.js";
import { describeError, log as defaultLog } from "./log.js";
import { createMembers } from "./organizations/members.js";
import { createSignup } from "./organizations/signup.js";
import { createPaymentEventHandler } from "./payments/events.js";
import { createPayPage } from "./payments/pay-page.js";
import { createPayments } from "./payments/payments.js";
import { createRefunds } from "./payments/refunds.js";
import { createRateLimiter } from "./ratelimit/limiter.js";
import { createReminders } from "./reminders/reminders.js";
import { createReports } from "./reports/reports.js";
import { createDomains } from "./sso/domains.js";
import { createSsoSettings } from "./sso/settings.js";
import { createAuditLog } from "./staff/audit-log.js";
import { createBackoffice } from "./staff/backoffice.js";
import { createWebhookEndpoints } from "./webhooks/endpoints.js";

const handle = (handler) => (req, res, next) => handler(req, res).catch(next);

// Routes are matched exactly: case and trailing slash count (SC-X.15).
export function createApp({
  database, paymentEvents, webhookSecrets, provider, files, jobs, keycloak, verifyToken, apiTokens, mailer, publicHttp, webhookSigningKey, resolveTxt, ssoIssuer, rateLimitStore, trustedProxies = [],
  sessionStore, signInWays, appUrl, staffEmailDomain, now, decide, taxRate, log = defaultLog, version = "dev", environment = "local",
} = {}) {
  const app = express();
  app.disable("x-powered-by");
  app.enable("case sensitive routing");
  app.enable("strict routing");
  app.set("trust proxy", trustedProxies);
  app.use(securityHeaders, cors(appUrl));

  // Sent after the change, by the mailer's method of that name.
  const toOwners = (notice) => (membership, change, requestId) => {
    database.withOrganization(membership, ({ members }) => members.ownerEmails())
      .then((emails) => Promise.all(emails.map((email) =>
        mailer[notice]({ email, organizationName: membership.organizationName, change }))))
      .catch((error) => log("org.owner_notice_failed", { requestId, ...describeError(error) }));
  };
  const notifyOwners = toOwners("ownerNotice"); // security changes (SC-AUTH-3.5)
  const tellOwners = toOwners("moneyNotice"); // refunds and credit notes (SC-RFD-1.4)

  const domains = createDomains({ database, notifyOwners, log, resolveTxt });
  const sso = createSsoSettings({ database, keycloak, publicHttp, ssoIssuer, notifyOwners, log });
  const signup = createSignup({ database, keycloak, mailer, log });
  const members = createMembers({ database, keycloak, mailer, notifyOwners, log });
  const customers = createCustomers({ database, log });
  const documents = createDocuments({ database, files, jobs, log });
  const payPage = createPayPage({ database, provider, documents, log });
  const invoices = createInvoices({ database, payPage, log, taxRate });
  const creditNotes = createCreditNotes({ database, payPage, tellOwners, log });
  const refunds = createRefunds({ database, tellOwners, log });
  const sending = createSending({ database, jobs, log });
  const attachments = createAttachments({ database, files, log });
  const webhookEndpoints = createWebhookEndpoints({ database, publicHttp, signingKey: webhookSigningKey, log });
  const reminders = createReminders({ database, jobs, log });
  const payments = createPayments({ database });
  const reports = createReports({ database, files, jobs, log });
  const exports = createExports({ database, files, jobs, log });
  const apiKeys = createApiKeys({ database, apiTokens, notifyOwners, log });
  const receivePaymentEvent = createPaymentEventHandler({ paymentEvents, secrets: webhookSecrets, validate: createValidator("ProviderEvent"), log });
  const account = createAccount({ database, appUrl });
  const auditLog = createAuditLog({ database });
  const sessions = createSessions({ store: sessionStore, appOrigin: appUrl, now });
  const signIn = createSignIn({ store: sessionStore, sessions, keycloak, ways: signInWays, log });
  const backoffice = createBackoffice({ database, sessions, staffEmailDomain, log, now });
  const { identify, authenticate, authenticatePerson, authorize, authorizeGrant, recordSelf, requireMember, requireStaff } = createAuth({
    verifyToken, resolveCaller: createCallerResolver({ database, domains }), sessions, recordView: backoffice.recordView, log, decide, now,
  });
  const { limit, limitOrganization, limitStaff, limitToken, watchStaff, withinEmailLimit } = createRateLimiter({ store: rateLimitStore, log });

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
  const invoiceJson = express.json({ limit: "1mb" }); // 200 line items don't fit in less (SC-X.17)
  app.use(["/v1", "/internal"], (_req, res, next) => {
    res.set("cache-control", "no-store");
    next();
  });

  // Every route starts with the limit for its x-rate-limit-class. Limits that
  // count something in the body come after validation, so typing mistakes don't
  // use them up.
  const inOrganization = (operation) => [identify, limit("standard"), authenticate, authorize(operation), validatePath];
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

  // Signing in with a browser. Without a session these are all there is to ask for.
  app.get("/v1/auth/sign-in", limit("public-auth"), validateQuery("organization"), handle(async (req, res) => {
    const { organization } = req.filters;
    await signIn.start(organization ? "sso" : "member", res, { organization });
  }));
  app.get("/v1/auth/callback", limit("public-auth"), handle((req, res) => signIn.finish(["member", "sso"], req, res)));
  app.post("/v1/auth/logout", limit("standard"), requireMember, refuseBody, handle(async (req, res) => {
    await signIn.signOut(res, req.member, req.id);
    res.status(204).end();
  }));

  app.get("/v1/me", identify, limit("standard"), authenticatePerson, recordSelf, handle(async (req, res) => res.json(members.describe(req.caller))));

  app.get("/v1/orgs/:orgId", ...inOrganization("getOrg"), handle(async (req, res) => {
    const organization = await database.withOrganization(req.membership, (repositories) => repositories.organization.get());
    const { publicId, name, createdAt } = organization;
    res.json({ id: publicId, name, logoUrl: documents.logoLink(organization), createdAt });
  }));
  // Whatever the Content-Type says: the bytes decide (SC-ATT-1.1).
  app.put("/v1/orgs/:orgId/logo", ...inOrganization("uploadLogo"), express.raw({ type: () => true, limit: "1mb", inflate: false }),
    handle(async (req, res) => {
      await documents.uploadLogo({ membership: req.membership, bytes: req.body, actor: actor(req) }, req.id);
      res.status(204).end();
    }));

  app.get("/v1/orgs/:orgId/audit-events", ...inOrganization("listAuditEvents"), validateQuery("cursor", "limit"), handle(async (req, res) => {
    res.json(await auditLog.list(req));
  }));
  app.get("/v1/orgs/:orgId/account", ...inOrganization("getAccount"), handle(async (req, res) => res.json(await account.get(req))));
  app.get("/v1/orgs/:orgId/referrals", ...inOrganization("getReferrals"), handle(async (req, res) => res.json(await account.referrals(req))));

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
  app.post("/v1/invites/accept", limit("public-auth"), identify, authenticatePerson, json, validateBody("LinkToken"), limitToken,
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

  app.get("/v1/orgs/:orgId/customers", ...inOrganization("listCustomers"), validateQuery("cursor", "limit", "q"), handle(async (req, res) => {
    res.json(await customers.list(req));
  }));
  app.post("/v1/orgs/:orgId/customers", ...inOrganization("createCustomer"), json, validateBody("CustomerWrite"), handle(async (req, res) => {
    res.status(201).json(await customers.create({ membership: req.membership, fields: req.body, actor: actor(req) }, req.id));
  }));
  app.get("/v1/orgs/:orgId/customers/:customerId", ...inOrganization("getCustomer"), handle(async (req, res) => {
    res.json(await customers.get({ membership: req.membership, customerId: req.params.customerId }));
  }));
  app.patch("/v1/orgs/:orgId/customers/:customerId", ...inOrganization("updateCustomer"), json, validateBody("CustomerWrite"),
    handle(async (req, res) => {
      res.json(await customers.update(
        { membership: req.membership, customerId: req.params.customerId, fields: req.body, actor: actor(req) }, req.id));
    }));
  app.delete("/v1/orgs/:orgId/customers/:customerId", ...sensitive("deleteCustomer"), handle(async (req, res) => {
    await customers.remove({ membership: req.membership, customerId: req.params.customerId, actor: actor(req) }, req.id);
    res.status(204).end();
  }));

  app.get("/v1/orgs/:orgId/invoices", ...inOrganization("listInvoices"),
    validateQuery("cursor", "limit", "q", "invoiceStatus", "invoiceSort", "expand"), handle(async (req, res) => {
      res.json(await invoices.list(req));
    }));
  app.post("/v1/orgs/:orgId/invoices", ...inOrganization("createInvoice"), invoiceJson, validateBody("InvoiceWrite"), handle(async (req, res) => {
    res.status(201).json(await invoices.create({ membership: req.membership, fields: req.body, creator: req.caller.user }, req.id));
  }));
  app.post("/v1/orgs/:orgId/invoices/bulk", ...sensitive("bulkInvoices"), json, validateBody("BulkRequest"), handle(async (req, res) => {
    res.json(await invoices.bulk({ membership: req.membership, ...req.body, allows: req.allows, actor: actor(req) }, req.id));
  }));
  app.get("/v1/orgs/:orgId/invoices/:invoiceId", ...inOrganization("getInvoice"), validateQuery("expand"), handle(async (req, res) => {
    res.json(await invoices.get({ membership: req.membership, invoiceId: req.params.invoiceId, expand: req.filters.expand }));
  }));
  app.patch("/v1/orgs/:orgId/invoices/:invoiceId", ...inOrganization("updateInvoice"), invoiceJson, validateBody("InvoiceWrite"),
    handle(async (req, res) => {
      res.json(await invoices.update(
        { membership: req.membership, invoiceId: req.params.invoiceId, fields: req.body, actor: actor(req) }, req.id));
    }));
  app.post("/v1/orgs/:orgId/invoices/:invoiceId/void", ...sensitive("voidInvoice"), handle(async (req, res) => {
    res.json(await invoices.void({ membership: req.membership, invoiceId: req.params.invoiceId, actor: actor(req) }, req.id));
  }));
  app.post("/v1/orgs/:orgId/invoices/:invoiceId/send", ...sensitive("sendInvoice"), handle(async (req, res) => {
    const { membership, params: { invoiceId } } = req;
    await sending.request({ membership, invoiceId, sender: req.caller.user }, req.id);
    // Still a draft: the worker issues it when the email goes out.
    res.status(202).json(await invoices.get({ membership, invoiceId }));
  }));

  app.get("/v1/orgs/:orgId/payments", ...inOrganization("listPayments"), validateQuery("cursor", "limit"), handle(async (req, res) => {
    res.json(await payments.list(req));
  }));
  // Their limits are per flow and count in the transaction that moves the money
  // (`money` in sensitive-flows.md).
  app.post("/v1/orgs/:orgId/payments/:paymentId/refunds", ...inOrganization("createRefund"), json, validateBody("RefundCreate"), requireIdempotencyKey,
    handle(async (req, res) => {
      res.status(201).json(await refunds.request({
        membership: req.membership, paymentId: req.params.paymentId, fields: req.body, requester: req.caller.user,
        viaApiToken: isApiToken(req.session), idempotencyKey: req.idempotencyKey,
      }, req.id));
    }));
  app.post("/v1/orgs/:orgId/invoices/:invoiceId/credit-notes", ...inOrganization("createCreditNote"), json, validateBody("CreditNoteCreate"),
    requireIdempotencyKey, handle(async (req, res) => {
      res.status(201).json(await creditNotes.issue({
        membership: req.membership, invoiceId: req.params.invoiceId, fields: req.body, issuer: req.caller.user, idempotencyKey: req.idempotencyKey,
      }, req.id));
    }));
  app.get("/v1/orgs/:orgId/credit-notes", ...inOrganization("listCreditNotes"), validateQuery("cursor", "limit"), handle(async (req, res) => {
    res.json(await creditNotes.list(req));
  }));

  // A link that works for 5 minutes, or "ask again shortly" while the file is made.
  function sendFile(res, link) {
    res.set("referrer-policy", "no-referrer"); // a payer's address holds their token
    if (link) return res.set("location", link).status(302).end();
    return res.set("retry-after", "2").status(202).end();
  }
  app.get("/v1/orgs/:orgId/invoices/:invoiceId/pdf", ...inOrganization("getInvoicePdf"), handle(async (req, res) => {
    sendFile(res, await documents.invoicePdf({ membership: req.membership, invoiceId: req.params.invoiceId }, req.id));
  }));

  // The limit counts the organization, and before the body is read.
  app.post("/v1/orgs/:orgId/invoices/:invoiceId/attachments", ...inOrganization("uploadAttachment"), limitOrganization("expensive"),
    express.raw({ type: () => true, limit: MAX_UPLOAD_BYTES, inflate: false }), handle(async (req, res) => {
      res.status(201).json(await attachments.upload({
        membership: req.membership, invoiceId: req.params.invoiceId, form: req.body, contentType: req.get("content-type"), uploader: req.caller.user }, req.id));
    }));
  app.get("/v1/orgs/:orgId/invoices/:invoiceId/attachments", ...inOrganization("listAttachments"), validateQuery("cursor", "limit"),
    handle(async (req, res) => {
      res.json(await attachments.list({ membership: req.membership, invoiceId: req.params.invoiceId, filters: req.filters }));
    }));
  app.get("/v1/orgs/:orgId/attachments/:attachmentId", ...inOrganization("getAttachment"), handle(async (req, res) => {
    const link = await attachments.link({ membership: req.membership, attachmentId: req.params.attachmentId });
    res.set("x-content-type-options", "nosniff").set("location", link).status(302).end();
  }));
  app.delete("/v1/orgs/:orgId/attachments/:attachmentId", ...inOrganization("deleteAttachment"), handle(async (req, res) => {
    await attachments.remove({ membership: req.membership, attachmentId: req.params.attachmentId, actor: actor(req) }, req.id);
    res.status(204).end();
  }));

  app.get("/v1/orgs/:orgId/webhook-endpoints", ...inOrganization("listWebhookEndpoints"), handle(async (req, res) => {
    res.json(await webhookEndpoints.list(req));
  }));
  app.post("/v1/orgs/:orgId/webhook-endpoints", ...sensitive("createWebhookEndpoint"), json, validateBody("WebhookEndpointCreate"),
    handle(async (req, res) => {
      res.status(201).json(await webhookEndpoints.create({ membership: req.membership, fields: req.body, creator: req.caller.user }, req.id));
    }));
  app.delete("/v1/orgs/:orgId/webhook-endpoints/:endpointId", ...inOrganization("deleteWebhookEndpoint"), handle(async (req, res) => {
    await webhookEndpoints.remove({ membership: req.membership, endpointId: req.params.endpointId, actor: actor(req) }, req.id);
    res.status(204).end();
  }));

  app.get("/v1/orgs/:orgId/reminder-settings", ...inOrganization("getReminderSettings"), handle(async (req, res) => {
    res.json(await reminders.settings(req));
  }));
  app.put("/v1/orgs/:orgId/reminder-settings", ...inOrganization("putReminderSettings"), json, validateBody("ReminderSettings"),
    handle(async (req, res) => {
      res.json(await reminders.saveSettings({ membership: req.membership, fields: req.body, actor: actor(req) }, req.id));
    }));
  // Counts the organization, never an address (SC-REM-2.2).
  app.post("/v1/orgs/:orgId/invoices/:invoiceId/reminders", ...inOrganization("sendReminder"), limitOrganization("costly"), json,
    validateBody("ReminderRequest"), handle(async (req, res) => {
      await reminders.send({ membership: req.membership, invoiceId: req.params.invoiceId, fields: req.body, sender: req.caller.user }, req.id);
      res.status(202).end();
    }));

  app.get("/v1/orgs/:orgId/reports", ...inOrganization("listReports"), handle(async (req, res) => res.json(await reports.list(req))));
  app.post("/v1/orgs/:orgId/reports", ...inOrganization("createReport"), json, validateBody("ReportWrite"), handle(async (req, res) => {
    res.status(201).json(await reports.create({ membership: req.membership, fields: req.body, creator: req.caller.user }, req.id));
  }));
  app.patch("/v1/orgs/:orgId/reports/:reportId", ...inOrganization("updateReport"), json, validateBody("ReportWrite"), handle(async (req, res) => {
    res.json(await reports.update({ membership: req.membership, reportId: req.params.reportId, fields: req.body, actor: actor(req) }, req.id));
  }));
  app.delete("/v1/orgs/:orgId/reports/:reportId", ...inOrganization("deleteReport"), handle(async (req, res) => {
    await reports.remove({ membership: req.membership, reportId: req.params.reportId, actor: actor(req) }, req.id);
    res.status(204).end();
  }));
  app.get("/v1/orgs/:orgId/reports/:reportId/latest", ...inOrganization("getReportOutput"), handle(async (req, res) => {
    sendFile(res, await reports.output({ membership: req.membership, reportId: req.params.reportId }));
  }));

  app.get("/v1/orgs/:orgId/api-keys", ...inOrganization("listApiKeys"), handle(async (req, res) => res.json(await apiKeys.list(req))));
  app.post("/v1/orgs/:orgId/api-keys", ...sensitive("createApiKey"), json, validateBody("ApiKeyCreate"), handle(async (req, res) => {
    res.status(201).json(await apiKeys.create({ membership: req.membership, fields: req.body, creator: req.caller.user }, req.id));
  }));
  app.delete("/v1/orgs/:orgId/api-keys/:keyId", ...sensitive("revokeApiKey"), handle(async (req, res) => {
    await apiKeys.revoke({ membership: req.membership, keyId: req.params.keyId, actor: actor(req) }, req.id);
    res.status(204).end();
  }));
  app.post("/v1/oauth/token", limit("public-auth"), express.urlencoded({ extended: false, limit: "16kb" }), validateBody("TokenRequest"),
    handle(async (req, res) => {
      res.json(await apiKeys.issueToken({ authorization: req.get("authorization"), scope: req.body.scope }, req.id));
    }));

  app.post("/v1/orgs/:orgId/exports", ...inOrganization("createExport"), limitOrganization("expensive"), json, validateBody("ExportCreate"),
    handle(async (req, res) => {
      res.status(202).json(await exports.start(
        { membership: req.membership, fields: req.body, requester: req.caller.user, apiKey: req.caller.apiKey }, req.id));
    }));
  app.get("/v1/orgs/:orgId/exports/:exportId", ...inOrganization("getExport"), handle(async (req, res) => {
    res.json(await exports.get({ membership: req.membership, exportId: req.params.exportId, actor: actor(req) }, req.id));
  }));

  // For payers, who have a link and no account (PAY-1).
  const payer = [limit("public-auth"), validateQuery(), refuseBody];
  app.get("/v1/pay/:payToken", ...payer, handle(async (req, res) => res.json(await payPage.view(req.params.payToken))));
  app.post("/v1/pay/:payToken/checkout", ...payer, handle(async (req, res) => res.json(await payPage.checkout(req.params.payToken, req.id))));
  app.get("/v1/pay/:payToken/pdf", ...payer, handle(async (req, res) => sendFile(res, await payPage.pdf(req.params.payToken, req.id))));
  app.post("/v1/abuse-reports", limit("public-auth"), json, validateBody("AbuseReport"), handle(async (req, res) => {
    await payPage.report(req.body, req.id);
    res.status(202).end();
  }));

  // The body stays as the bytes that arrived: that's what is signed (SC-PAY-2.1).
  app.post("/v1/webhooks/payments", limit("webhook-in"), express.raw({ type: () => true, limit: "64kb", inflate: false }),
    handle(async (req, res) => {
      await receivePaymentEvent({ rawBody: req.body, signature: req.get("provider-signature") }, req.id);
      res.status(204).end();
    }));

  // --- Staff (ADR-008) ---

  app.get("/internal/staff/sign-in", limit("public-auth"), validateQuery(), handle((_req, res) => signIn.start("staff", res)));
  app.get("/internal/staff/callback", limit("public-auth"), handle((req, res) => signIn.finish(["staff"], req, res)));
  // Everything under /internal/admin, whether or not there is such a route. The edge sends
  // nobody here from outside the staff network, and this doesn't rely on that (SC-ADM-1.1).
  app.use("/internal/admin", limit("admin"), requireStaff);
  const staffRequest = (req) => ({ staff: req.staff, ip: req.ip, requestId: req.id });
  app.get("/internal/admin/orgs", limitStaff("standard"), validateQuery("q"), handle(async (req, res) => {
    res.json(await backoffice.search({ q: req.filters.q, ...staffRequest(req) }));
  }));
  app.get("/internal/admin/orgs/:orgId", limitStaff("standard"), validatePath, watchStaff, handle(async (req, res) => {
    res.json(await backoffice.view({ organizationPublicId: req.params.orgId, ...staffRequest(req) }));
  }));
  app.post("/internal/admin/orgs/:orgId/impersonate", limitStaff("sensitive"), validatePath, json, validateBody("ImpersonationStart"), watchStaff,
    handle(async (req, res) => {
      res.json(await backoffice.impersonate({ organizationPublicId: req.params.orgId, ...req.body, res, ...staffRequest(req) }));
    }));
  app.delete("/internal/admin/impersonation", limitStaff("standard"), handle(async (req, res) => {
    await backoffice.endImpersonation({ res, ...staffRequest(req) });
    res.status(204).end();
  }));
  app.get("/internal/admin/jobs", limitStaff("standard"), validateQuery(), handle(async (req, res) => res.json(await backoffice.jobs(staffRequest(req)))));
  app.post("/internal/admin/logout", limitStaff("standard"), refuseBody, handle(async (req, res) => {
    if (req.staff.impersonation) await backoffice.endImpersonation(staffRequest(req));
    await signIn.signOut(res, req.staff, req.id);
    res.status(204).end();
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
