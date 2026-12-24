# Duebird — Privacy Review (payer and member personal data)

> **Model answer.** Learning with GarSec? [Try it yourself](../../learn/p1/task-5-vendors-and-privacy.md) first.

| | |
|---|---|
| Version | 1.0 |
| Owner | Youssef Fahmy — tech lead and AppSec engineer |
| Status | Approved at P1 requirements review (2026-12-15) |
| Last updated | 2026-12-15 |

A light review using the [LINDDUN](https://linddun.org/) privacy threat categories. Payers matter most here: they never signed up to Duebird, yet Duebird holds their names, emails, phone numbers, addresses, and payment history.

## Personal data held

| Whose | Data | Why it's needed | Kept for |
|---|---|---|---|
| Payers | Name, email, phone, address, tax ID | Invoicing and reminders | While the customer record exists; name and tax ID on issued invoices for the legal retention period |
| Payers | Payment status, card brand, last 4 digits | Showing payment history | As long as the invoice |
| Members | Name, email, sign-in history, IP addresses | Accounts, security, audit | Account lifetime; security logs 1 year |
| Staff | Name, email, actions | Audit of support access | 2 years |

## Findings by LINDDUN category

| Category | Risk for Duebird | Decision |
|---|---|---|
| **Linking** | One person who is a payer of many Duebird organizations could be profiled across them. | No cross-organization view of payers exists, for staff or users. Payer records are per organization. |
| **Identifying** | Pay links in URLs end up in browser history, logs, and referrer headers. | Strict referrer policy on payer pages; pay tokens are not written to access logs; tokens stop working once the invoice is paid or voided. |
| **Non-repudiation** | Not a privacy risk here; audit logs are intended to attribute actions to members and staff. | No change. |
| **Detecting** | Not applicable. | — |
| **Data disclosure** | Payer data sent to vendors beyond what they need. | Tax provider receives no names, emails, or tax IDs; SMS provider receives only the phone number and message. |
| **Unawareness** | Payers don't know Duebird processes their data. | Payer pages and emails name Duebird as the processor and link to its privacy notice. |
| **Non-compliance** | Requests to delete or export a payer's data can't be met. | `deleteCustomer` removes personal data except what issued invoices legally require; `createExport` covers customer data. |

## Requirements this creates

1. No endpoint or staff tool lists a person across organizations.
2. Payer pages send `Referrer-Policy: no-referrer`; pay tokens are masked in access logs.
3. Vendor data minimisation exactly as listed in `vendor-reviews.md`.
4. Customer deletion as defined in SC-CUS-1.2.
5. Logs store member IDs, not emails; payer personal fields are never logged.
