// Who may do what inside an organization, for every operation in the contract.
// It mirrors security/test-plan/authorization-matrix.csv, which is the source of
// truth: test/security/authorization-matrix.test.js compares every cell.
// Anything not listed here is refused.
const everyone = ["owner", "accountant", "viewer"];
const bookkeepers = ["owner", "accountant"];
const owners = ["owner"];

// `scope`: what an API token needs instead of a role. An operation without one isn't
// there for tokens.
// `freshMfa`: also needs an MFA check within the last 10 minutes (SC-AUTH-3.5).
// It doesn't apply to tokens, which can't do one, so an operation with both a scope and
// this needs a lower limit of its own for them (SC-RFD-1.4).
// `viewersNeedMfa`: a viewer may put off setting up MFA, but then can't take data out
// (SC-AUTH-1.2, RA-002).
// `view`: staff who see the product as a member may do it too (SC-ADM-2.1). Whatever
// doesn't say so is refused to them, so a new operation is, until someone decides.
export const policy = {
  getOrg: { roles: everyone, view: true },
  updateOrg: { roles: owners },
  uploadLogo: { roles: owners },
  listMembers: { roles: everyone, view: true },
  updateMember: { roles: owners },
  removeMember: { roles: owners },
  createInvite: { roles: owners },
  listAuditEvents: { roles: owners, view: true },
  getSso: { roles: owners, view: true },
  putSso: { roles: owners, freshMfa: true },
  addSsoDomain: { roles: owners, freshMfa: true },
  verifySsoDomain: { roles: owners, freshMfa: true },
  listCustomers: { roles: everyone, view: true, scope: "customers:read" },
  createCustomer: { roles: bookkeepers, scope: "customers:write" },
  getCustomer: { roles: everyone, view: true, scope: "customers:read" },
  updateCustomer: { roles: bookkeepers, scope: "customers:write" },
  deleteCustomer: { roles: owners },
  listInvoices: { roles: everyone, view: true, scope: "invoices:read" },
  createInvoice: { roles: bookkeepers, scope: "invoices:write" },
  getInvoice: { roles: everyone, view: true, scope: "invoices:read" },
  updateInvoice: { roles: bookkeepers, scope: "invoices:write" },
  sendInvoice: { roles: bookkeepers, scope: "invoices:write" },
  voidInvoice: { roles: bookkeepers, scope: "invoices:write" },
  bulkInvoices: { roles: bookkeepers, scope: "invoices:write" },
  getInvoicePdf: { roles: everyone, view: true, scope: "invoices:read" },
  listAttachments: { roles: everyone, view: true, scope: "attachments:read" },
  uploadAttachment: { roles: bookkeepers, scope: "attachments:write" },
  getAttachment: { roles: everyone, view: true, scope: "attachments:read" },
  deleteAttachment: { roles: bookkeepers, scope: "attachments:write" },
  listPayments: { roles: everyone, view: true, scope: "payments:read" },
  createRefund: { roles: bookkeepers, scope: "refunds:write", freshMfa: true },
  createCreditNote: { roles: bookkeepers, scope: "refunds:write" },
  listCreditNotes: { roles: everyone, view: true, scope: "payments:read" },
  listWebhookEndpoints: { roles: owners, view: true },
  createWebhookEndpoint: { roles: owners },
  deleteWebhookEndpoint: { roles: owners },
  getReminderSettings: { roles: everyone, view: true },
  putReminderSettings: { roles: bookkeepers },
  sendReminder: { roles: bookkeepers, scope: "invoices:write" },
  listReports: { roles: everyone, view: true },
  createReport: { roles: bookkeepers },
  updateReport: { roles: bookkeepers },
  deleteReport: { roles: bookkeepers },
  getReportOutput: { roles: everyone, view: true },
  listApiKeys: { roles: owners, view: true },
  createApiKey: { roles: owners, freshMfa: true },
  revokeApiKey: { roles: owners },
  createExport: { roles: everyone, scope: "exports:create", viewersNeedMfa: true },
  getExport: { roles: everyone, view: true, scope: "exports:create", viewersNeedMfa: true },
  getAccount: { roles: owners, view: true },
  getReferrals: { roles: owners, view: true },
};

export const MFA_MAX_AGE_SECONDS = 10 * 60;

export const hasFreshMfa = ({ mfa, signedInAt }, now = Date.now()) =>
  mfa === true && now / 1000 - signedInAt <= MFA_MAX_AGE_SECONDS;

// Set in tokens.js, for tokens that this API signed. Sessions from Keycloak never have it.
export const isApiToken = (session) => session?.apiToken === true;

// Resolves to "allow", "not_found", "mfa_required", or "unauthorized" for a kind of
// credential that the operation doesn't take.
export function decide({ operation, role, session, now }) {
  const rule = Object.hasOwn(policy, operation) ? policy[operation] : null;
  if (isApiToken(session)) {
    if (!rule?.scope) return "unauthorized";
    return session.scopes.includes(rule.scope) ? "allow" : "not_found";
  }
  if (!rule || !rule.roles.includes(role)) return "not_found";
  if (session?.view) return rule.view ? "allow" : "not_found";
  if (rule.freshMfa && !hasFreshMfa(session, now)) return "mfa_required";
  if (rule.viewersNeedMfa && role === "viewer" && session.mfa !== true) return "mfa_required";
  return "allow";
}

// Whether a token may be issued: it asks for something, and for nothing that its key lacks
// (SC-API-2.1).
export const isWithin = (wanted, granted) => wanted.length > 0 && wanted.every((scope) => granted.includes(scope));

// Then the keys they created go, except those that an owner keeps (SC-ORG-3.3).
export const losesOwnership = (from, to) => from === "owner" && to === "viewer";

// Making someone an owner needs a fresh MFA check too, whichever way it's done.
export const grantNeedsFreshMfa = (role) => role === "owner";
