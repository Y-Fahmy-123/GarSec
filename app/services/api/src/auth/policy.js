// Who may do what inside an organization, for every operation in the contract.
// It mirrors security/test-plan/authorization-matrix.csv, which is the source of
// truth: test/security/authorization-matrix.test.js compares every cell.
// Anything not listed here is refused.
const everyone = ["owner", "accountant", "viewer"];
const bookkeepers = ["owner", "accountant"];
const owners = ["owner"];

// `freshMfa`: also needs an MFA check within the last 10 minutes (SC-AUTH-3.5).
// `tokensWithoutMfa`: except for an API token, which can't do one. The operation
// then has its own, lower limit for tokens.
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
  listCustomers: { roles: everyone, view: true },
  createCustomer: { roles: bookkeepers },
  getCustomer: { roles: everyone, view: true },
  updateCustomer: { roles: bookkeepers },
  deleteCustomer: { roles: owners },
  listInvoices: { roles: everyone, view: true },
  createInvoice: { roles: bookkeepers },
  getInvoice: { roles: everyone, view: true },
  updateInvoice: { roles: bookkeepers },
  sendInvoice: { roles: bookkeepers },
  voidInvoice: { roles: bookkeepers },
  bulkInvoices: { roles: bookkeepers },
  getInvoicePdf: { roles: everyone, view: true },
  uploadAttachment: { roles: bookkeepers },
  getAttachment: { roles: everyone, view: true },
  deleteAttachment: { roles: bookkeepers },
  listPayments: { roles: everyone, view: true },
  createRefund: { roles: bookkeepers, freshMfa: true, tokensWithoutMfa: true },
  createCreditNote: { roles: bookkeepers },
  listCreditNotes: { roles: everyone, view: true },
  listWebhookEndpoints: { roles: owners, view: true },
  createWebhookEndpoint: { roles: owners },
  deleteWebhookEndpoint: { roles: owners },
  getReminderSettings: { roles: everyone, view: true },
  putReminderSettings: { roles: bookkeepers },
  sendReminder: { roles: bookkeepers },
  listReports: { roles: everyone, view: true },
  createReport: { roles: bookkeepers },
  updateReport: { roles: bookkeepers },
  deleteReport: { roles: bookkeepers },
  getReportOutput: { roles: everyone, view: true },
  listApiKeys: { roles: owners, view: true },
  createApiKey: { roles: owners, freshMfa: true },
  revokeApiKey: { roles: owners },
  createExport: { roles: everyone },
  getExport: { roles: everyone, view: true },
  getAccount: { roles: owners, view: true },
  getReferrals: { roles: owners, view: true },
};

export const MFA_MAX_AGE_SECONDS = 10 * 60;

export const hasFreshMfa = ({ mfa, signedInAt }, now = Date.now()) =>
  mfa === true && now / 1000 - signedInAt <= MFA_MAX_AGE_SECONDS;

// Set by whatever verifies API tokens, once they exist (E13). Sessions from
// Keycloak never have it, so until then this is always false.
export const isApiToken = (session) => session?.apiToken === true;

// Resolves to "allow", "not_found" or "mfa_required".
export function decide({ operation, role, session, now }) {
  const rule = Object.hasOwn(policy, operation) ? policy[operation] : null;
  if (!rule || !rule.roles.includes(role)) return "not_found";
  if (session?.view) return rule.view ? "allow" : "not_found";
  const mfaApplies = rule.freshMfa && !(rule.tokensWithoutMfa && isApiToken(session));
  if (mfaApplies && !hasFreshMfa(session, now)) return "mfa_required";
  return "allow";
}

// Making someone an owner needs a fresh MFA check too, whichever way it's done.
export const grantNeedsFreshMfa = (role) => role === "owner";
