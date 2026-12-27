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
export const policy = {
  getOrg: { roles: everyone },
  updateOrg: { roles: owners },
  uploadLogo: { roles: owners },
  listMembers: { roles: everyone },
  updateMember: { roles: owners },
  removeMember: { roles: owners },
  createInvite: { roles: owners },
  listAuditEvents: { roles: owners },
  getSso: { roles: owners },
  putSso: { roles: owners, freshMfa: true },
  addSsoDomain: { roles: owners, freshMfa: true },
  verifySsoDomain: { roles: owners, freshMfa: true },
  listCustomers: { roles: everyone },
  createCustomer: { roles: bookkeepers },
  getCustomer: { roles: everyone },
  updateCustomer: { roles: bookkeepers },
  deleteCustomer: { roles: owners },
  listInvoices: { roles: everyone },
  createInvoice: { roles: bookkeepers },
  getInvoice: { roles: everyone },
  updateInvoice: { roles: bookkeepers },
  sendInvoice: { roles: bookkeepers },
  voidInvoice: { roles: bookkeepers },
  bulkInvoices: { roles: bookkeepers },
  getInvoicePdf: { roles: everyone },
  uploadAttachment: { roles: bookkeepers },
  getAttachment: { roles: everyone },
  deleteAttachment: { roles: bookkeepers },
  listPayments: { roles: everyone },
  createRefund: { roles: bookkeepers, freshMfa: true, tokensWithoutMfa: true },
  createCreditNote: { roles: bookkeepers },
  listCreditNotes: { roles: everyone },
  listWebhookEndpoints: { roles: owners },
  createWebhookEndpoint: { roles: owners },
  deleteWebhookEndpoint: { roles: owners },
  getReminderSettings: { roles: everyone },
  putReminderSettings: { roles: bookkeepers },
  sendReminder: { roles: bookkeepers },
  listReports: { roles: everyone },
  createReport: { roles: bookkeepers },
  updateReport: { roles: bookkeepers },
  deleteReport: { roles: bookkeepers },
  getReportOutput: { roles: everyone },
  listApiKeys: { roles: owners },
  createApiKey: { roles: owners, freshMfa: true },
  revokeApiKey: { roles: owners },
  createExport: { roles: everyone },
  getExport: { roles: everyone },
  getAccount: { roles: owners },
  getReferrals: { roles: owners },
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
  const mfaApplies = rule.freshMfa && !(rule.tokensWithoutMfa && isApiToken(session));
  if (mfaApplies && !hasFreshMfa(session, now)) return "mfa_required";
  return "allow";
}

// Making someone an owner needs a fresh MFA check too, whichever way it's done.
export const grantNeedsFreshMfa = (role) => role === "owner";
