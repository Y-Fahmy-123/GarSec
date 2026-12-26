# Duebird — Product Vision

> **Training project.** Duebird is a fictional company and product, built in the open as a hands-on AppSec and DevSecOps learning resource. The training edition is deliberately vulnerable: run it only on your own machine.

| | |
|---|---|
| Version | 1.0 (first release) |
| Owner | Youssef Fahmy — tech lead and AppSec engineer |
| Status | Approved for P0 |
| Last updated | 2026-12-11 |

## The problem

Small businesses lose time and cash flow to invoicing. They build invoices in spreadsheets, chase late payers by hand, and keep receipts in email threads. Full accounting suites and ERPs solve this but are heavy, expensive, and slow to set up. Lightweight invoice generators are easy but stop at the PDF: no payment collection, no reminders, no integrations.

## The product

Duebird is a multi-tenant SaaS that lets a small business send an invoice, get paid, and follow up automatically, without becoming an accounting system. A business signs up, invites its team, creates customers and invoices, and sends a payment link. The customer pays on a checkout page hosted by the payment provider. Duebird tracks what is owed, reminds late payers by email and SMS, handles credit notes and refunds, and exposes an API and webhooks so other tools can integrate.

**One-line pitch:** invoices that get paid, without the accounting software.

## Personas

| Persona | Who they are | What they need from Duebird | What they must never be able to do |
|---|---|---|---|
| **Business owner** | Runs a 2–50 person business; sets up the account | Fast setup, team access control, a clear view of what's owed, single sign-on with their company identity provider | See or change another business's data |
| **Accountant** | Staff member or external bookkeeper working inside one or more businesses | Create and send invoices in bulk, issue credit notes and refunds, run reports, export data | Act outside the role and businesses they were granted |
| **Customer (payer)** | The business's client; receives an invoice link; has no Duebird account | Open the invoice, pay it securely, download the PDF | See any other invoice, or change what they owe |
| **Duebird support staff** | Internal employee helping businesses with problems | Look up an organization, view it as the user sees it, check background jobs | Act without leaving an attributable record |

API integrators are not a separate persona: they are owners or accountants using API keys.

## Scope for v1.0

1. **Organizations and team:** sign up, create an organization, invite members, assign owner, accountant, or viewer roles.
2. **Sign-in:** email and password, magic-link login, and enterprise single sign-on with the organization's own identity provider.
3. **Customers and invoices:** draft, send, partial payment, paid, and void states; search and filters; bulk actions.
4. **Payments:** hosted checkout at the payment provider; payment status updated from the provider's signed notifications.
5. **Credit notes and refunds:** credit notes against invoices, customer credit balances, refunds through the payment provider.
6. **Receipts and attachments:** upload and store supporting documents.
7. **Invoice PDFs:** branded invoices with the organization's logo and tax calculated through a tax provider.
8. **Reminders:** scheduled email and SMS reminders for unpaid invoices.
9. **Webhooks:** organizations subscribe their own URLs to invoice and payment events.
10. **Saved reports:** organizations define reports that are built overnight.
11. **Public API:** API keys per organization, scoped access, short-lived access tokens.
12. **Referral program:** subscription credit for referring new businesses.
13. **Support backoffice:** organization lookup, view-as-user for support, background job monitoring.

Later versions (1.1, 1.2, …) are planned after launch, when the product is enhanced.

## Non-goals for v1.0

- **No card data.** Duebird never sees, stores, or transmits card numbers (see ADR-001).
- **No real money.** All payment, tax, and SMS providers are mock services run locally.
- **Not an accounting system:** no general ledger, bank reconciliation, tax filing, payroll, or inventory.
- **One currency per organization;** multi-currency is out of scope.
- **No mobile apps;** the web app is responsive.
- **No AI features.**

## Success measures

**Product**

- A new organization sends its first invoice within 10 minutes of signing up.
- Most reminders go out automatically, with no manual chasing.
- Paid invoices reach the paid state without manual status changes.

**Security commitments**

- One organization can never read or change another organization's data.
- Money only moves through flows the product defines, with amounts that reconcile with the payment provider.
- Every action by staff or by an API key is attributable to a person or key.
- The product meets OWASP ASVS 5.0 Level 2 for every applicable requirement, or has a recorded, time-limited risk acceptance.
- Nothing reaches production except reviewed code, built by the pipeline.

## Constraints

- **Team:** one tech lead and AppSec engineer; development by the engineering team under review.
- **Platform:** everything runs on a self-hosted "company-in-a-box" (Gitea, CI runners, registries, a local Kubernetes cluster) on a 16 GB laptop.
- **Stack:** Express API, Python worker, React web app, PostgreSQL, Redis, an S3-compatible file store, Keycloak.
- **Timeline:** about 39 weeks from inception to a maintained, hardened 1.0.

## Related documents

- `data-classification.md` — data types, sensitivity, and crown jewels
- `../adr/ADR-001-no-card-data.md` — why Duebird never handles card data
