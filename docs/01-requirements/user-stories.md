# Duebird v1.0 — User Stories, Abuse Cases, and Security Criteria

> **Model answer.** Learning with GarSec? [Try it yourself](../../learn/p1/task-1-abuse-cases.md) first.

| | |
|---|---|
| Version | 1.0 |
| Owner | Hazem Wael (product manager) for stories; Youssef Fahmy (AppSec) for abuse cases and security criteria |
| Status | Approved at P1 requirements review (2026-12-15) |
| Last updated | 2026-12-23 (P2 threat model) |

## How to read this

- **Story IDs** (`ORG-1`) are stable; tests, pull requests, and threat model entries refer to them.
- **`security-impact`** marks stories that must meet checks 4–7 of the [security Definition of Done](../00-inception/security-definition-of-done.md). Stories without it carry a one-line reason.
- **Abuse cases** (`AB-nn`) describe what an attacker or a misbehaving user wants. Each is answered by one or more security criteria, or by a recorded decision not to.
- **Security criteria** (`SC-…`) are written as testable statements and cite the [ASVS baseline](../00-inception/asvs-baseline.md) requirement they come from. Each becomes an automated test in P4.
- **Endpoints** refer to `operationId`s in [`api/openapi.yaml`](../../api/openapi.yaml).
- **Roles:** owner, accountant, viewer (tenant roles); staff (Duebird employees); payer (an invoice's recipient, no account).

## Cross-cutting security criteria

These apply to every story and are not repeated below.

| ID | Criterion | ASVS |
|---|---|---|
| SC-X.1 | Every request inside `/v1/orgs/{orgId}` checks that the caller is a member of that organization with a role listed in the operation's `x-roles`. Non-members get 404, so organization IDs can't be probed. | V8.2.1, V8.2.2, V8.4.1 |
| SC-X.2 | Authorization is decided on the server, by the policy engine. If the policy engine errors or times out, the request is denied (fails closed). | V8.3.1, V16.5.3 |
| SC-X.3 | All database access goes through the tenant-scoped repository layer; PostgreSQL row-level security enforces the same boundary as a second layer for every database role, including the worker's. | V8.4.1 |
| SC-X.4 | Request bodies are validated against the OpenAPI schema; unknown fields are rejected, so server-set fields can't be mass-assigned. | V2.2.1, V15.3.3 |
| SC-X.5 | SQL is built only with parameterized queries; identifiers such as sort columns come only from allowlists. | V1.2.4 |
| SC-X.6 | Responses return only fields in the response schema for the caller's role. | V8.2.3, V15.3.1 |
| SC-X.7 | Errors return the generic `Error` shape; stack traces, SQL, and internal hostnames never reach the client. | V16.5.1 |
| SC-X.8 | Each `x-audit-event` is written to the append-only audit log with actor, how they signed in (directly, or through which provider), organization, target, time, and source IP. | V16.3.3 |
| SC-X.9 | Authentication attempts (success and failure) and authorization failures are logged; Restricted values are never logged. | V16.3.1, V16.3.2 |
| SC-X.10 | Messages between the API and the worker are JSON with a fixed schema; no language-native serialization. Redis requires authentication. | V1.5.2, V13.2.1 |
| SC-X.11 | Outbound HTTP from any service goes through the shared safe HTTP client: HTTPS only, destination resolved at connect time, private, loopback, link-local and metadata ranges refused, redirects not followed, timeouts on connect and read. | V15.3.2, V13.2.4 |
| SC-X.12 | Every random token, ID, or secret meant to be unguessable comes from a CSPRNG with at least 128 bits of entropy. | V11.5.1 |
| SC-X.13 | Every background job can run twice without repeating its effect: no second refund, charge, email or SMS. | V2.3.3 |
| SC-X.14 | A background job names a database row that records an already authorized request. The worker acts only on what that row says and only if its state allows it, never on values in the job. | V8.3.1, V2.3.1 |
| SC-X.15 | The API serves only operations in the OpenAPI contract, matched case-sensitively after one round of URL normalisation. Any other path gets 404, and CI fails if a served route isn't in the contract. | V8.3.1, V13.4.5 |
| SC-X.16 | Access logs at the edge and in the API replace pay, invite and sign-in tokens and file signatures in URLs with a fixed marker. | V16.2.5 |
| SC-X.17 | Work is bounded: database statements stop after 5 seconds in the API, list pages return at most 100 items, and request bodies are limited to 1 MiB except uploads. | V15.1.3, V15.2.2 |
| SC-X.18 | Refunds and reconciliation run in their own worker process with their own queue. Only that worker holds the payment provider's key. An endpoint that fails 20 deliveries in a row is paused. | V13.2.2, V13.3.2, V15.2.2 |

---

## E1 — Organizations, roles, members

### ORG-1 Sign up and create an organization — `security-impact`
As a business owner, I want to sign up with my email and create my organization, so that I can start invoicing.

**Acceptance criteria**
- Signup takes an email, organization name, and optional referral code (`signup`).
- A verification email activates the organization (`verifySignup`); until then nothing is created.
- The person who signs up becomes the organization's first owner and must enrol MFA before reaching the dashboard.

**Abuse cases**
- AB-01: A bot creates thousands of organizations to abuse free features or referral credit.
- AB-02: Someone signs up with another person's email to squat their business name.
- AB-03: An attacker uses signup responses to discover which emails already have accounts.

**Security criteria**
- SC-ORG-1.1: `signup` responds identically (status, body, timing within 100 ms) whether or not the email exists. (V6.3.1)
- SC-ORG-1.2: Nothing is created until the email is verified; verification tokens are single use and expire after 24 hours. (V6.4.1)
- SC-ORG-1.3: Signup is limited per IP and per email domain per the `public-auth` rate class. (V2.4.1)

### ORG-2 Invite a member — `security-impact`
As an owner, I want to invite colleagues and outside accountants with a role, so that they can work in my organization.

**Acceptance criteria**
- Owners invite by email and role (`createInvite`); the invitee accepts after signing in (`acceptInvite`).
- One person can belong to several organizations with different roles (accountants often work for many businesses).

**Abuse cases**
- AB-04: A forwarded or leaked invite link lets the wrong person join.
- AB-05: An owner account is used to send invite spam to arbitrary addresses.

**Security criteria**
- SC-ORG-2.1: An invite is single use, expires after 7 days, and can be accepted only by a signed-in user whose verified email equals the invited email. (V6.4.1, V8.2.2)
- SC-ORG-2.2: Invites are limited per organization per the `sensitive` rate class. (V2.4.1)

### ORG-3 Change a role or remove a member — `security-impact`
As an owner, I want to change roles and remove people, so that access matches who still works with us.

**Acceptance criteria**
- Only owners call `updateMember` and `removeMember`.
- The last owner can't be demoted or removed.

**Abuse cases**
- AB-06: An accountant promotes themselves to owner.
- AB-07: A removed member keeps using an open session or an API key they created.
- AB-63: An owner who has been demoted keeps using an API key they created.

**Security criteria**
- SC-ORG-3.1: Non-owners calling `updateMember` or `removeMember` get 404 and the attempt is logged. (V8.2.1, V16.3.2)
- SC-ORG-3.2: A role change or removal ends all of that member's sessions immediately; removal also revokes API keys they created. (V7.4.2)
- SC-ORG-3.3: Demoting an owner lists the API keys they created. Each is revoked unless the acting owner chooses to keep it. (V7.4.2, V8.2.1)

### ORG-4 Work across several organizations — `security-impact`
As an accountant serving several businesses, I want to switch between them, so that I don't need separate accounts.

**Acceptance criteria**
- `getMe` lists memberships; the web app switches organization by changing the `orgId` in requests.

**Abuse cases**
- AB-08: A member of organization A replaces the `orgId` in a request with organization B's.

**Security criteria**
- SC-ORG-4.1: Membership and role are resolved from `orgId` on every request, never cached from a previous organization; the authorization test matrix includes a member of another organization for every endpoint. (V8.4.1)

### ORG-5 See who did what — `security-impact`
As an owner, I want an audit log of actions in my organization, so that I can investigate mistakes and disputes.

**Acceptance criteria**
- `listAuditEvents` shows events newest first, including actions taken by Duebird staff.

**Abuse cases**
- AB-09: An insider alters or deletes audit entries to hide a fraudulent refund.
- AB-10: A staff member's actions during impersonation appear as the customer's own.

**Security criteria**
- SC-ORG-5.1: The application's database role can insert audit events but not update or delete them. (V16.4.2)
- SC-ORG-5.2: During impersonation, `actor` is the staff member and `onBehalfOf` is the user. (V16.3.3)
- SC-ORG-5.3: Every audit event is also sent, within one minute, to a log store that no application or database role can change. (V16.4.3)

---

## E2 — Sign-in

### AUTH-1 Sign in with a password and MFA — `security-impact`
As a member, I want to sign in with my password and an authenticator app, so that my account is protected.

**Acceptance criteria**
- Password sign-in, password reset, and TOTP MFA are handled by Keycloak.
- Owners, accountants, and staff enrol MFA at first sign-in. Viewers may defer for 14 days (RA-002).

**Abuse cases**
- AB-11: Credential stuffing with passwords leaked from other sites.
- AB-12: A viewer who never enrols MFA keeps a password-only account forever.

**Security criteria**
- SC-AUTH-1.1: The Keycloak realm enforces brute-force detection, a 12-character minimum, and a breached-password check. (V6.2.1, V6.3.1)
- SC-AUTH-1.3: Lockout after failed sign-ins is temporary, at most 15 minutes, so an attacker can't lock someone out for good. (V6.3.1)
- SC-AUTH-1.2: A viewer without MFA can't call `createExport` or obtain API tokens, and is locked out 14 days after joining until enrolled. (V6.3.3, RA-002)

### AUTH-2 Sign in with a magic link — `security-impact`
As a member, I want to sign in from a link in my email, so that I don't have to remember a password.

**Acceptance criteria**
- `requestMagicLink` emails a link; `verifyMagicLink` signs the user in and then asks for MFA if enrolled.

**Abuse cases**
- AB-13: An attacker predicts or brute-forces magic-link tokens.
- AB-14: A link intercepted from email is used later, or twice.
- AB-15: Responses reveal whether an email has an account.

**Security criteria**
- SC-AUTH-2.1: Tokens have at least 128 bits from a CSPRNG, are stored only as hashes, are single use, and expire after 15 minutes. (V11.5.1, V6.6.2)
- SC-AUTH-2.2: A magic link replaces only the password factor; MFA is still required where enrolled. Magic links are refused for organizations that enforce SSO. (V6.3.3, V6.3.4)
- SC-AUTH-2.3: `requestMagicLink` responds identically for known and unknown emails. (V6.3.1)
- SC-AUTH-2.4: Opening a magic link shows which account it signs in to and asks for a click. Loading the page alone doesn't use up the link. (V6.5.1)

### AUTH-3 Manage my sessions — `security-impact`
As a member, I want to see and end my active sessions, so that I can cut off a lost device.

**Acceptance criteria**
- `listSessions`, `endSession`, `logout`.

**Abuse cases**
- AB-16: A stolen session cookie keeps working after the user logs out.

**Security criteria**
- SC-AUTH-3.1: Logout invalidates the session on the server and in Keycloak; the old cookie is rejected afterwards. (V7.4.1)
- SC-AUTH-3.2: The session cookie uses the `__Host-` prefix and is Secure, HttpOnly, and SameSite=Lax. (V3.3.1, V3.3.3, V3.3.4)
- SC-AUTH-3.3: Member sessions end after 3 days idle or 30 days in total; staff sessions after 30 minutes idle or 8 hours. (V7.3.1, V7.3.2)
- SC-AUTH-3.4: The session gets a new identifier at sign-in, after an MFA check, and when impersonation starts or ends. (V7.2.4)
- SC-AUTH-3.5: Changing SSO settings, creating an API key, and granting the owner role require an MFA check within the last 10 minutes. All owners are told by email. (V7.5.1)

---

## E3 — Enterprise SSO

### SSO-1 Connect our identity provider — `security-impact`
As an owner of a larger business, I want my staff to sign in with our company identity provider, so that joiners and leavers are managed in one place.

**Acceptance criteria**
- Owners configure an OIDC provider (`putSso`) and verify their email domains by DNS TXT record (`addSsoDomain`, `verifySsoDomain`).
- Optionally, SSO can be enforced for all members.

**Abuse cases**
- AB-17: A tenant configures an identity provider it controls and makes it assert another person's email, to take over that person's Duebird account in another organization.
- AB-18: The client secret is read back from the API.
- AB-57: An administrator of one organization uses its identity provider to sign in as a shared member, such as an external accountant, and opens the member's other organizations.
- AB-61: An attacker who controls a tenant's provider signs in as a member, then sets a new password or MFA device to keep the account and reach other organizations.

**Security criteria**
- SC-SSO-1.1: An identity from a tenant's provider is identified by provider and subject ID, is accepted only if the tenant has verified the email's domain, and is never linked to an account that signs in directly. (V6.8.1)
- SC-SSO-1.2: Only signed ID tokens from the configured issuer with the expected audience are accepted. (V6.8.2, V9.2.3)
- SC-SSO-1.3: `clientSecret` is write-only and never returned. (V8.2.3)
- SC-SSO-1.4: A session opened through a tenant's provider gives access to that tenant only, and can't set or reset a password or MFA device. (V6.8.1, V8.4.1)
- SC-SSO-1.5: A domain can be verified by one organization at a time, and is checked again every week. If the DNS record is gone, sign-in through that domain stops. (V6.8.1)
- SC-SSO-1.6: When SSO is enforced, a member whose email domain the tenant has verified can open that organization only through its provider. (V6.3.4)

---

## E4 — Customers

### CUS-1 Manage customers — `security-impact`
As an accountant, I want to keep my customers' contact and tax details, so that invoices go to the right place.

**Acceptance criteria**
- `listCustomers`, `createCustomer`, `getCustomer`, `updateCustomer`; owners can delete (`deleteCustomer`).

**Abuse cases**
- AB-19: A viewer edits a customer's email to redirect future invoices.
- AB-20: A deleted customer's personal data lingers in exports and backups.

**Security criteria**
- SC-CUS-1.1: Viewers get 404 on all customer write operations. (V8.2.1)
- SC-CUS-1.2: Deleting a customer removes personal fields everywhere except the name and tax ID on issued invoices, which are kept for legal records. (V14.2.4)

---

## E5 — Invoices

### INV-1 Create and edit draft invoices — `security-impact`
As an accountant, I want to create invoices with line items, so that I can bill customers.

**Acceptance criteria**
- `createInvoice`, `updateInvoice` (drafts only); totals and tax are calculated on the server.

**Abuse cases**
- AB-21: Negative, huge, or fractional amounts produce wrong totals.
- AB-22: The request sets `status: "paid"` or `amountPaid` directly.

**Security criteria**
- SC-INV-1.1: Amounts are integers in minor units within the schema bounds; totals are computed server-side and checked for overflow. (V1.4.2, V2.2.3)
- SC-INV-1.2: Only fields in `InvoiceWrite` are accepted. (V15.3.3)

### INV-2 Send an invoice — `security-impact`
As an accountant, I want to email an invoice with a payment link, so that my customer can pay online.

**Acceptance criteria**
- `sendInvoice` emails the customer a link containing a pay token.

**Abuse cases**
- AB-23: Pay links are guessed or enumerated to see other invoices.
- AB-60: Someone creates an organization named after a well-known company and sends fake invoices to strangers from Duebird's own address.

**Security criteria**
- SC-INV-2.1: Pay tokens have at least 128 bits from a CSPRNG and map to exactly one invoice. (V11.5.1)
- SC-INV-2.2: Invoice emails say which organization sent them through Duebird, contain no sender-supplied HTML, and have a report-abuse link. A new organization can email at most 20 different recipients a day until one of its invoices is paid. (V2.4.1)

### INV-3 Search, filter, and sort — `security-impact`
As an accountant, I want to find invoices by customer, status, and due date, so that I can chase what's late.

**Acceptance criteria**
- `listInvoices` with `q`, `status`, `sort`, `expand`.

**Abuse cases**
- AB-24: Injection through search text or the sort parameter.
- AB-25: `expand` pulls in other users' private fields.

**Security criteria**
- SC-INV-3.1: Sort values come only from the schema's enum; search text is always a bound parameter. (V1.2.4)
- SC-INV-3.2: `expand=createdBy` returns only `PublicUser` fields; `expand=customer` returns only `Customer` fields. (V15.3.1)

### INV-4 Bulk actions — `security-impact`
As an accountant, I want to send, void, or remind many invoices at once, so that month-end takes minutes.

**Acceptance criteria**
- `bulkInvoices` with up to 100 IDs; returns a result per ID.

**Abuse cases**
- AB-26: Another organization's invoice IDs are mixed into a bulk request.

**Security criteria**
- SC-INV-4.1: Each ID is checked for organization and role individually; failing IDs return `not_found` and are never acted on. (V8.2.2, V8.4.1)

### INV-5 Void an invoice — `security-impact`
As an accountant, I want to void an invoice sent by mistake.

**Acceptance criteria**
- `voidInvoice` only for invoices that received no money; otherwise a credit note is required.

**Abuse cases**
- AB-27: Voiding a paid invoice to hide revenue or trigger a refund dispute.

**Security criteria**
- SC-INV-5.1: Void is refused with 409 once money was received: the invoice is paid or partially paid, or has a payment that succeeded, was refunded or partially refunded, or is held for review. A payment that failed or was never finished doesn't prevent it. (V2.3.1)

---

## E6 — Payments

### PAY-1 Payer views and pays an invoice — `security-impact`
As a payer, I want to open the invoice link and pay by card, so that I can settle the bill quickly.

**Acceptance criteria**
- `getPayerInvoice`, `getPayerPdf`, `startCheckout` redirect to the provider's hosted checkout (ADR-001).

**Abuse cases**
- AB-28: The payer changes the amount in the checkout request.
- AB-29: The pay token is used to reach other invoices or organization data.
- AB-62: The payer pays twice in two browser tabs, or pays an invoice while it's being voided.

**Security criteria**
- SC-PAY-1.1: Checkout amount and currency come from the stored invoice; the request carries none. (V2.2.1)
- SC-PAY-1.2: A pay token grants read access to one invoice's `PayerInvoice` view and its PDF, nothing else. (V8.2.2)
- SC-PAY-1.3: An invoice has at most one open checkout session, and voiding the invoice closes it. A payment that arrives for a paid or void invoice is recorded and held for a refund decision. (V2.3.1, V2.3.2)

### PAY-2 Record the payment result — `security-impact`
As the system, I want to mark invoices paid only when the payment provider confirms payment.

**Acceptance criteria**
- `paymentWebhook` processes provider events (ADR-001 requirements 2–4).

**Abuse cases**
- AB-30: A forged webhook marks an invoice paid.
- AB-31: A real webhook is replayed to record a payment twice.

**Security criteria**
- SC-PAY-2.1: The signature is verified in constant time over the raw body; events older than 5 minutes are rejected. (V11.6.1)
- SC-PAY-2.2: Each provider event ID is processed once; amount and currency must match the checkout session, or the event is held for review. (V2.3.3)
- SC-PAY-2.3: The signed body of every accepted provider event is stored for 13 months, readable only by the payment handler and reconciliation. (V16.3.3)

### PAY-3 Reconcile with the provider — `security-impact`
As the finance owner of Duebird, I want a daily comparison of our payment records with the provider's, so that any mismatch is caught within a day.

**Acceptance criteria**
- A daily worker job compares records and alerts on differences.

**Abuse cases**
- AB-32: A bug or attack records payments that never happened, and nobody notices.

**Security criteria**
- SC-PAY-3.1: The reconciliation job alerts on any payment, refund, or amount present on one side only. (V16.3.3)
- SC-PAY-3.2: An alert is raised if reconciliation hasn't finished successfully in the last 26 hours. (V16.3.4)

---

## E7 — Credit notes and refunds

### CRN-1 Issue a credit note — `security-impact`
As an accountant, I want to reduce what a customer owes, so that I can correct mistakes and give discounts.

**Acceptance criteria**
- `createCreditNote`. On an unpaid invoice it lowers what's owed. On a paid invoice it becomes customer credit. Credit notes can never total more than the invoice (clarified with the product manager in the P2 threat model).

**Abuse cases**
- AB-33: A credit note larger than the invoice creates spendable customer credit.
- AB-64: A credit note and a refund are both issued for the same paid invoice, so the customer gets the money back twice.

**Security criteria**
- SC-CRN-1.1: Credit note amount ≤ invoice total − amount credited, checked inside one database transaction. (V2.3.2, V2.3.3)
- SC-CRN-1.2: Requires an `Idempotency-Key`; repeats return the first result. (V2.3.3)
- SC-CRN-1.3: Everything given back on an invoice (refunds plus customer credit from credit notes) never exceeds what was paid, checked in one transaction. Not met in v1.0: accepted as RA-004. (V2.2.3, V2.3.2)

### RFD-1 Refund a payment — `security-impact`
As an accountant, I want to refund all or part of a payment, so that I can resolve disputes.

**Acceptance criteria**
- `createRefund`; the provider performs the refund using the payment ID Duebird stored (ADR-001 requirement 5).

**Abuse cases**
- AB-34: Refunding more than was paid, through one large request or many small parallel ones.
- AB-35: Refunding a payment that belongs to another organization.
- AB-65: A leaked integration key with the refund scope sends refunds, and no MFA check applies.

**Security criteria**
- SC-RFD-1.1: Refund amount ≤ captured amount − earlier refunds, checked under a row lock on the payment. (V2.3.2, V2.3.4)
- SC-RFD-1.2: The payment is loaded through the tenant-scoped repository; a payment of another organization returns 404. (V8.4.1)
- SC-RFD-1.3: From the web app, requires MFA in the current session. Always requires an `Idempotency-Key`. (V2.3.3)
- SC-RFD-1.4: An API token can't do MFA, so refunds made with one are limited to 5 a day per organization and every one is emailed to the owners. (V2.3.2, V2.4.1)

---

## E8 — Receipts and attachments

### ATT-1 Upload and download receipts — `security-impact`
As an accountant, I want to attach receipts and documents to invoices, so that records are in one place.

**Acceptance criteria**
- `uploadAttachment`, `getAttachment`, `deleteAttachment`; JPEG, PNG, PDF; 10 MiB maximum.

**Abuse cases**
- AB-36: Uploading HTML or SVG disguised as an image to run script in another user's browser.
- AB-37: A crafted filename writes outside the intended storage location.
- AB-38: Downloading another organization's file by guessing its storage key.
- AB-58: Uploading an infected document that a colleague later opens.

**Security criteria**
- SC-ATT-1.1: File type is decided by content inspection against the allowlist; anything else is rejected. (V5.2.2)
- SC-ATT-1.2: Storage keys are generated by the server; the uploaded filename is display-only and sanitised. (V5.3.2, V5.4.1)
- SC-ATT-1.3: Downloads are authorized by loading the attachment record through the tenant-scoped repository, never by the key's format. Responses use `Content-Disposition: attachment` and `nosniff`. (V8.4.1, V3.4.4)
- SC-ATT-1.4: Files are scanned for malware before anyone can download them. Not met in v1.0: accepted as RA-003. (V5.4.3)

---

## E9 — Invoice PDFs and tax

### PDF-1 Branded invoice PDFs — `security-impact`
As a business owner, I want invoices with my logo and correct tax, so that they look professional and are legally right.

**Acceptance criteria**
- The logo is uploaded (`uploadLogo`), not fetched from a URL. Tax is calculated by the tax provider. The worker renders the PDF in headless Chromium.

**Abuse cases**
- AB-39: Invoice notes or branding inject HTML into the PDF template.
- AB-40: A compromised tax provider returns content that is rendered as HTML.
- AB-41: The renderer is made to fetch internal URLs and print them into the PDF.

**Security criteria**
- SC-PDF-1.1: Every value placed in the template, including every tax provider field, is HTML-escaped by the template engine's autoescape. (V1.2.1, V1.3.7)
- SC-PDF-1.2: Tax provider responses are validated against a schema; unexpected fields are dropped, not rendered. (V2.2.1)
- SC-PDF-1.3: The renderer runs with JavaScript disabled and no network access at all; logos and fonts are embedded in the page. (V13.2.5)

Decision: logo by upload instead of URL removes an outbound request path entirely.

---

## E10 — Outbound webhooks

### WHK-1 Register webhook endpoints — `security-impact`
As an owner, I want Duebird to notify my systems when invoices change, so that my tools stay in sync.

**Acceptance criteria**
- `createWebhookEndpoint`, `listWebhookEndpoints`, `deleteWebhookEndpoint`; deliveries are retried with backoff.

**Abuse cases**
- AB-42: Registering an internal URL to make Duebird probe or attack its own network.
- AB-43: Someone forges or replays webhook deliveries to the customer.

**Security criteria**
- SC-WHK-1.1: Deliveries use the safe HTTP client (SC-X.11); the host is resolved and checked on every attempt, not only at registration. (V15.3.2)
- SC-WHK-1.2: Each delivery is signed with a per-endpoint secret over timestamp and body. (V11.6.1)
- SC-WHK-1.3: The body of an endpoint's response is never stored or shown. (V15.3.2)

---

## E11 — Reminders

### REM-1 Automatic reminders — no security impact beyond cross-cutting rules
As an accountant, I want reminders sent automatically after the due date, so that I don't chase payments by hand.

Reason for no `security-impact`: it's a schedule setting; sending is covered by REM-2.

### REM-2 Send a reminder now — `security-impact`
As an accountant, I want to send a reminder by email or SMS immediately, optionally to up to 3 extra contacts at the customer.

**Acceptance criteria**
- `sendReminder` with channels and up to 3 extra recipients.

**Abuse cases**
- AB-44: Mass SMS sending burns Duebird's SMS budget.
- AB-45 (**rejected, see P1 review decision 2**): A tenant uses reminders to harass people who aren't really its customers.

**Security criteria**
- SC-REM-2.1: At most 3 extra recipients per request. (V2.2.1)
- SC-REM-2.2: SMS sending counts against a per-organization daily limit, and rate limiting keys on the authenticated organization, never on a client-supplied IP header. (V2.3.2, V15.3.4)

---

## E12 — Saved reports

### RPT-1 Define saved reports — `security-impact`
As an accountant, I want to save report definitions that run overnight, so that numbers are ready in the morning.

**Acceptance criteria**
- `createReport`, `updateReport`, `deleteReport`, `getReportOutput`; columns and filters only from fixed lists.

**Abuse cases**
- AB-46: SQL injected through column names or filters in a stored definition, executed later by the worker.
- AB-47: CSV output opens in a spreadsheet and runs formulas.

**Security criteria**
- SC-RPT-1.1: Definitions are validated against the schema on create and on update. (V2.2.2)
- SC-RPT-1.2: The worker builds report queries from the allowlist with quoted identifiers and bound parameters, under a database role subject to row-level security. (V1.2.4, V8.4.1)
- SC-RPT-1.3: CSV cells starting with `=`, `+`, `-`, `@`, tab, or carriage return are prefixed with a single quote. (V1.2.10 is L3; applied anyway because the output is opened in spreadsheets)

---

## E13 — Public API

### API-1 API keys — `security-impact`
As an owner, I want scoped API keys, so that my other tools can integrate with Duebird.

**Acceptance criteria**
- `createApiKey`, `listApiKeys`, `revokeApiKey`; scopes chosen at creation; optional expiry.

**Abuse cases**
- AB-48: A key leaks in a public repository.

**Security criteria**
- SC-API-1.1: Keys are shown once, stored as hashes, and carry a recognisable prefix (`dbk_`) so secret scanners can find them. (V11.4.1)

### API-2 Access tokens — `security-impact`
As an integrator, I want to exchange my API key for a short-lived token.

**Acceptance criteria**
- `issueToken` with `client_credentials` and requested scopes.

**Abuse cases**
- AB-49: Asking for scopes the key doesn't have, such as `refunds:write` from a read-only key.

**Security criteria**
- SC-API-2.1: Requested scopes must be a subset of the key's scopes, or the request is rejected. (V8.2.1)
- SC-API-2.2: Tokens are RS256 only, audience `duebird-api`, 15-minute lifetime; the API rejects other algorithms, audiences, and expired tokens. (V9.1.2, V9.2.1, V9.2.3)

### API-3 Data export — `security-impact`
As an accountant, I want to export invoices, customers, and payments, so that I can use them in accounting software.

**Acceptance criteria**
- `createExport` runs a job; `getExport` returns a download link. This is the only export mechanism.

**Abuse cases**
- AB-50: An export job includes another organization's rows.

**Security criteria**
- SC-API-3.1: Export jobs run with the organization ID from the authenticated request only; download links are pre-signed for 15 minutes. (V8.4.1)

---

## E14 — Plan, credit, and referrals

### REF-1 Refer other businesses — `security-impact`
As an owner, I want a referral link that earns account credit when a referred business starts using Duebird, so that I pay less.

**Acceptance criteria**
- `getReferrals` shows the link and earned credit; `getAccount` shows plan and credit balance.
- A referral earns credit when the referred organization sends its first invoice. There is no real charging in v1.0; credit is a balance.

**Abuse cases**
- AB-51 (**rejected, see P1 review decision 1**): A user farms credit by referring organizations they create themselves.

**Security criteria**
- None beyond the cross-cutting rules, by the product manager's decision. Monitoring is manual (see [`sensitive-flows.md`](sensitive-flows.md)).

---

## E15 — Admin backoffice

### ADM-1 Staff look up organizations — `security-impact`
As a support agent, I want to find an organization and see its details, so that I can help customers.

**Acceptance criteria**
- `adminSearchOrgs`, `adminGetOrg` under `/internal/admin`, for staff only.

**Abuse cases**
- AB-52: A customer reaches staff routes because the protection lives only in network routing.

**Security criteria**
- SC-ADM-1.1: Every `/internal/admin` request requires a staff session from the staff Keycloak realm with MFA, checked in the application. Network rules are a second layer, never the only one. (V8.3.1)
- SC-ADM-1.2: Staff sign in with a passkey, which can't be phished. (V6.3.3; the hardware requirement is L3 and applied anyway, because one staff account reaches every tenant)
- SC-ADM-1.3: Keycloak's admin console, `master` realm and account pages are reachable only from the staff network. (V13.4.5)

### ADM-2 Staff view the product as a user — `security-impact`
As a support agent, I want to see what a customer sees, so that I can reproduce their problem.

**Acceptance criteria**
- `adminImpersonate`, `adminEndImpersonation`; reason required; 30 minutes maximum.

**Abuse cases**
- AB-53: A staff member uses impersonation to move money or read data without a trace.
- AB-59: A staff member impersonates someone who belongs to several organizations, to see ones that never asked for help.

**Security criteria**
- SC-ADM-2.1: Impersonation is read-only: every state-changing operation is refused, including refunds and credit notes. (V8.2.1)
- SC-ADM-2.2: Every action during impersonation is audited with the staff member as actor (SC-ORG-5.2) and the reason. (V16.3.3)
- SC-ADM-2.3: An impersonation session covers only the organization in the request and can't target a staff account. (V8.2.2, V8.4.1)

### ADM-3 Staff monitor background jobs — `security-impact`
As an engineer on call, I want to see queued and failed jobs, so that I can fix stuck work.

**Acceptance criteria**
- A job monitoring dashboard, reachable only by staff.

**Abuse cases**
- AB-54: The dashboard is exposed and shows job arguments containing secrets or links.

**Security criteria**
- SC-ADM-3.1: The dashboard requires staff authentication in every environment and is never routed publicly. (V13.4.5, V8.3.1)
- SC-ADM-3.2: Job arguments carry IDs only. The worker looks up secrets itself, and generates tokens for links when it builds the message, storing only their hash. (V13.3.2)
- SC-ADM-3.3: The dashboard can't stop, cancel or start jobs, and shows only the type of an error, not its text. (V8.2.1, V16.2.5)

---

## E16 — Web app

### WEB-1 Browser app on its own subdomain — `security-impact`
As a member, I want a fast web app, so that daily work is quick.

**Acceptance criteria**
- A single-page app served from `app.duebird.test`, calling `api.duebird.test` with the session cookie.

**Abuse cases**
- AB-55: A malicious website reads Duebird data through the user's browser.
- AB-56: Duebird pages are framed for clickjacking.

**Security criteria**
- SC-WEB-1.1: CORS allows exactly `https://app.duebird.test` with credentials; no patterns or reflected origins. (V3.4.2)
- SC-WEB-1.2: Responses carry CSP with `frame-ancestors 'none'`, HSTS, `nosniff`, and a strict referrer policy. (V3.4.1, V3.4.3–V3.4.6)

---

## Coverage summary

| | Count |
|---|---|
| Epics | 16 |
| Stories | 34 |
| Stories labelled `security-impact` | 33 |
| Abuse cases | 65 |
| Abuse cases rejected by the product manager | 2 (AB-45, AB-51) |
| Security criteria | 18 cross-cutting + 85 story-level |
