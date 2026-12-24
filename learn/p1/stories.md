# Duebird stories, before AppSec

This is what the product manager hands you: 34 stories with ordinary acceptance criteria. Nobody has thought about security yet. That's your job in [task 1](task-1-abuse-cases.md) and [task 2](task-2-security-criteria.md).

Names in `code` are operations in the API. Don't look them up yet: the finished contract gives away answers.

## E1 — Organizations, roles, members

### ORG-1 Sign up and create an organization

As a business owner, I want to sign up with my email and create my organization, so that I can start invoicing.

**Acceptance criteria**

- Signup takes an email, organization name, and optional referral code (`signup`).
- A verification email activates the organization (`verifySignup`); until then nothing is created.
- The person who signs up becomes the organization's first owner and must enrol MFA before reaching the dashboard.

### ORG-2 Invite a member

As an owner, I want to invite colleagues and outside accountants with a role, so that they can work in my organization.

**Acceptance criteria**

- Owners invite by email and role (`createInvite`); the invitee accepts after signing in (`acceptInvite`).
- One person can belong to several organizations with different roles (accountants often work for many businesses).

### ORG-3 Change a role or remove a member

As an owner, I want to change roles and remove people, so that access matches who still works with us.

**Acceptance criteria**

- Only owners call `updateMember` and `removeMember`.
- The last owner can't be demoted or removed.

### ORG-4 Work across several organizations

As an accountant serving several businesses, I want to switch between them, so that I don't need separate accounts.

**Acceptance criteria**

- `getMe` lists memberships; the web app switches organization by changing the `orgId` in requests.

### ORG-5 See who did what

As an owner, I want an audit log of actions in my organization, so that I can investigate mistakes and disputes.

**Acceptance criteria**

- `listAuditEvents` shows events newest first, including actions taken by Duebird staff.

## E2 — Sign-in

### AUTH-1 Sign in with a password and MFA

As a member, I want to sign in with my password and an authenticator app, so that my account is protected.

**Acceptance criteria**

- Password sign-in, password reset, and TOTP MFA are handled by Keycloak.
- Owners, accountants, and staff enrol MFA at first sign-in. Viewers may defer for 14 days.

### AUTH-2 Sign in with a magic link

As a member, I want to sign in from a link in my email, so that I don't have to remember a password.

**Acceptance criteria**

- `requestMagicLink` emails a link; `verifyMagicLink` signs the user in and then asks for MFA if enrolled.

### AUTH-3 Manage my sessions

As a member, I want to see and end my active sessions, so that I can cut off a lost device.

**Acceptance criteria**

- `listSessions`, `endSession`, `logout`.

## E3 — Enterprise SSO

### SSO-1 Connect our identity provider

As an owner of a larger business, I want my staff to sign in with our company identity provider, so that joiners and leavers are managed in one place.

**Acceptance criteria**

- Owners configure an OIDC provider (`putSso`) and verify their email domains by DNS TXT record (`addSsoDomain`, `verifySsoDomain`).
- Optionally, SSO can be enforced for all members.

## E4 — Customers

### CUS-1 Manage customers

As an accountant, I want to keep my customers' contact and tax details, so that invoices go to the right place.

**Acceptance criteria**

- `listCustomers`, `createCustomer`, `getCustomer`, `updateCustomer`; owners can delete (`deleteCustomer`).

## E5 — Invoices

### INV-1 Create and edit draft invoices

As an accountant, I want to create invoices with line items, so that I can bill customers.

**Acceptance criteria**

- `createInvoice`, `updateInvoice` (drafts only); totals and tax are calculated on the server.

### INV-2 Send an invoice

As an accountant, I want to email an invoice with a payment link, so that my customer can pay online.

**Acceptance criteria**

- `sendInvoice` emails the customer a link containing a pay token.

### INV-3 Search, filter, and sort

As an accountant, I want to find invoices by customer, status, and due date, so that I can chase what's late.

**Acceptance criteria**

- `listInvoices` with `q`, `status`, `sort`, `expand`.

### INV-4 Bulk actions

As an accountant, I want to send, void, or remind many invoices at once, so that month-end takes minutes.

**Acceptance criteria**

- `bulkInvoices` with up to 100 IDs; returns a result per ID.

### INV-5 Void an invoice

As an accountant, I want to void an invoice sent by mistake.

**Acceptance criteria**

- `voidInvoice` only for invoices with no payments; otherwise a credit note is required.

## E6 — Payments

### PAY-1 Payer views and pays an invoice

As a payer, I want to open the invoice link and pay by card, so that I can settle the bill quickly.

**Acceptance criteria**

- `getPayerInvoice`, `getPayerPdf`, `startCheckout` redirect to the provider's hosted checkout (ADR-001).

### PAY-2 Record the payment result

As the system, I want to mark invoices paid only when the payment provider confirms payment.

**Acceptance criteria**

- `paymentWebhook` processes provider events (ADR-001 requirements 2–4).

### PAY-3 Reconcile with the provider

As the finance owner of Duebird, I want a daily comparison of our payment records with the provider's, so that any mismatch is caught within a day.

**Acceptance criteria**

- A daily worker job compares records and alerts on differences.

## E7 — Credit notes and refunds

### CRN-1 Issue a credit note

As an accountant, I want to reduce what a customer owes, so that I can correct mistakes and give discounts.

**Acceptance criteria**

- `createCreditNote`; any credit beyond the invoice's outstanding balance is refused.

### RFD-1 Refund a payment

As an accountant, I want to refund all or part of a payment, so that I can resolve disputes.

**Acceptance criteria**

- `createRefund`; the provider performs the refund using the payment ID Duebird stored (ADR-001 requirement 5).

## E8 — Receipts and attachments

### ATT-1 Upload and download receipts

As an accountant, I want to attach receipts and documents to invoices, so that records are in one place.

**Acceptance criteria**

- `uploadAttachment`, `getAttachment`, `deleteAttachment`; JPEG, PNG, PDF; 10 MiB maximum.

## E9 — Invoice PDFs and tax

### PDF-1 Branded invoice PDFs

As a business owner, I want invoices with my logo and correct tax, so that they look professional and are legally right.

**Acceptance criteria**

- The logo is uploaded (`uploadLogo`), not fetched from a URL. Tax is calculated by the tax provider. The worker renders the PDF in headless Chromium.

## E10 — Outbound webhooks

### WHK-1 Register webhook endpoints

As an owner, I want Duebird to notify my systems when invoices change, so that my tools stay in sync.

**Acceptance criteria**

- `createWebhookEndpoint`, `listWebhookEndpoints`, `deleteWebhookEndpoint`; deliveries are retried with backoff.

## E11 — Reminders

### REM-1 Automatic reminders

As an accountant, I want reminders sent automatically after the due date, so that I don't chase payments by hand.
### REM-2 Send a reminder now

As an accountant, I want to send a reminder by email or SMS immediately, optionally to up to 3 extra contacts at the customer.

**Acceptance criteria**

- `sendReminder` with channels and up to 3 extra recipients.

## E12 — Saved reports

### RPT-1 Define saved reports

As an accountant, I want to save report definitions that run overnight, so that numbers are ready in the morning.

**Acceptance criteria**

- `createReport`, `updateReport`, `deleteReport`, `getReportOutput`; columns and filters only from fixed lists.

## E13 — Public API

### API-1 API keys

As an owner, I want scoped API keys, so that my other tools can integrate with Duebird.

**Acceptance criteria**

- `createApiKey`, `listApiKeys`, `revokeApiKey`; scopes chosen at creation; optional expiry.

### API-2 Access tokens

As an integrator, I want to exchange my API key for a short-lived token.

**Acceptance criteria**

- `issueToken` with `client_credentials` and requested scopes.

### API-3 Data export

As an accountant, I want to export invoices, customers, and payments, so that I can use them in accounting software.

**Acceptance criteria**

- `createExport` runs a job; `getExport` returns a download link. This is the only export mechanism.

## E14 — Plan, credit, and referrals

### REF-1 Refer other businesses

As an owner, I want a referral link that earns account credit when a referred business starts using Duebird, so that I pay less.

**Acceptance criteria**

- `getReferrals` shows the link and earned credit; `getAccount` shows plan and credit balance.
- A referral earns credit when the referred organization sends its first invoice. There is no real charging in v1.0; credit is a balance.

## E15 — Admin backoffice

### ADM-1 Staff look up organizations

As a support agent, I want to find an organization and see its details, so that I can help customers.

**Acceptance criteria**

- `adminSearchOrgs`, `adminGetOrg` under `/internal/admin`, for staff only.

### ADM-2 Staff view the product as a user

As a support agent, I want to see what a customer sees, so that I can reproduce their problem.

**Acceptance criteria**

- `adminImpersonate`, `adminEndImpersonation`; reason required; 30 minutes maximum.

### ADM-3 Staff monitor background jobs

As an engineer on call, I want to see queued and failed jobs, so that I can fix stuck work.

**Acceptance criteria**

- A job monitoring dashboard, reachable only by staff.

## E16 — Web app

### WEB-1 Browser app on its own subdomain

As a member, I want a fast web app, so that daily work is quick.

**Acceptance criteria**

- A single-page app served from `app.duebird.test`, calling `api.duebird.test` with the session cookie.
