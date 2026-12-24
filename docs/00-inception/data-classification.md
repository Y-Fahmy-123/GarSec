# Duebird — Data Classification and Crown Jewels

> **Model answer.** Learning with GarSec? [Try it yourself](../../learn/p0/task-2-classify-data.md) first.

| | |
|---|---|
| Version | 1.0 |
| Owner | Youssef Fahmy — tech lead and AppSec engineer |
| Status | Approved for P0 |
| Last updated | 2026-12-11 |

This document decides how much protection each kind of data gets. Every later security decision (threat model priority, bug severity, logging, retention) refers back to it.

## Sensitivity levels

| Level | Definition | Minimum handling rules |
|---|---|---|
| **Restricted** | Loss or tampering causes direct financial loss, account takeover, or compromise of every tenant | Encrypted at rest and in transit; access limited to named services and roles; every access and change audit-logged; never written to application logs, URLs, or job payloads; secrets rotated on a schedule and on any suspected exposure |
| **Confidential** | Loss harms a business or its customers (privacy, competitive harm, regulatory notice) | Encrypted at rest and in transit; tenant-scoped on every read and write; access logged; not written to application logs in clear |
| **Internal** | Useful to an attacker for reconnaissance but harmless alone | Not exposed publicly; reviewed before logging, since internal data often carries confidential fields by accident |
| **Public** | Intended for anyone | Integrity still matters: changes go through review |

**Rule for mixed data:** a record, file, log line, or message takes the highest level of anything inside it.

## Data inventory

| Data type | Sensitivity | Where it lives | Who can access it | Impact if leaked | Impact if altered |
|---|---|---|---|---|---|
| **Money movement:** payments, refunds, credit notes, customer credit balances, referral credits | Restricted | PostgreSQL; mirrored at the payment provider | Owner and accountant of the tenant; the payment-confirmation handler; the worker for refunds | Reveals a business's revenue and its customers' payment behaviour | Direct financial loss: money paid out twice, invoices marked paid without payment, unearned credit |
| **Authentication data:** password hashes, MFA secrets, magic-link and reset tokens, sessions | Restricted | Keycloak database; PostgreSQL; Redis (sessions); tokens in outgoing email | The user it belongs to; the identity service | Account takeover, including staff accounts | Locks users out, or lets an attacker sign in as them |
| **API keys and issued access tokens** | Restricted | Hashes in PostgreSQL; plaintext only in the customer's systems | Owner creates and revokes; the API validates | Programmatic access to a tenant's data and money actions | Wider access than the key was granted |
| **Signing and integration secrets:** token-signing keys, webhook signing secrets, payment-provider webhook secret, vendor API keys, SSO client secrets | Restricted | Secrets store; injected into service environments at runtime | Only the service that uses each one; never humans in day-to-day work | Forged payment confirmations, forged webhooks, self-minted tokens, impersonation of Duebird to vendors | Same as leak, plus outages when a secret silently stops matching |
| **Source code, pipeline configuration, CI secrets, deploy credentials, container images** | Restricted | Gitea, CI runners, package and container registries, Kubernetes | Engineers by role; CI service accounts by job | Exposes design details and every secret the pipeline holds | Attacker-controlled code running in production for every tenant |
| **Audit logs** | Restricted (integrity) | Append-only log store | Security and support leads, read-only | Reveals staff and customer activity patterns | Actions become unattributable; disputes and incidents cannot be investigated |
| **Tenant SSO configuration:** identity provider URLs, certificates, claim mappings | Restricted | PostgreSQL and Keycloak | Owner of the tenant; Duebird support with an audit record | Reveals the tenant's identity setup | Sign-ins for the tenant's users controlled by someone else |
| **Invoices and line items** | Confidential | PostgreSQL (row-level security per tenant); generated PDFs in the file store | Tenant members by role; the payer for their own invoice; support staff when viewing as a user | Competitive and customer privacy harm; possible regulatory notice | Wrong amounts sent to customers; disputes; revenue loss |
| **Customer (payer) personal data:** names, emails, phone numbers, addresses, tax IDs | Confidential | PostgreSQL; appears in PDFs, emails, and SMS; parts sent to the SMS and tax providers | Tenant members by role; the specific vendor for the field it needs | Privacy breach for people who never signed up to Duebird | Invoices and reminders sent to the wrong person |
| **Uploaded receipts and attachments** | Confidential | The file store, keyed per tenant | Tenant members by role | Financial and personal documents exposed | Malicious or swapped files served to other users |
| **Saved report definitions and outputs** | Confidential | Definitions in PostgreSQL; outputs in the file store | Tenant members by role; the worker that builds them | Reveals financial summaries | Definitions are executed by the worker, so tampering affects what the worker runs |
| **Webhook subscriptions** | Confidential | PostgreSQL | Owner of the tenant; the worker that delivers them | Reveals the tenant's integrations | Event data sent to an endpoint the tenant didn't choose |
| **Application logs, metrics, and job queue contents** | Internal (often carries higher-level data by accident) | Loki, Prometheus, Redis, the job monitoring dashboard | Engineering | Reconnaissance; any secrets or tokens that leaked into them | Misleading investigations |
| **Organization profile and branding:** name, logo, address | Internal | PostgreSQL; the file store | Tenant members; appears on invoices sent to payers | Low | Invoices that look like they come from someone else |
| **Marketing site, public docs, OpenAPI contract** | Public | Docs site and repository | Anyone | None | Misleading integrators or users |

## Crown jewels

These five get the deepest threat modeling in P2, the strictest review in P4, and the highest severity floor in the bug bar.

| Rank | Crown jewel | Why it ranks here |
|---|---|---|
| 1 | **Integrity of money movement** | The only place a single bug turns directly into lost money. Business-logic flaws here pass every scanner. |
| 2 | **Tenant isolation** of invoices, payer data, and documents | One cross-tenant read exposes every customer of every business on the platform, and ends trust in a multi-tenant product. |
| 3 | **Credentials and signing secrets** | They unlock everything else on this list. One leaked signing key forges payments; one leaked staff session reaches every tenant. |
| 4 | **The delivery pipeline:** code to production | Whoever controls the pipeline controls production. It holds more credentials than the product itself. |
| 5 | **Audit trail integrity** | Without trustworthy attribution, incidents can't be investigated and disputes about who moved money can't be settled. |

## How this document is used

- **Threat modeling (P2):** every crown jewel needs at least one attack tree; every Restricted data store needs a STRIDE pass.
- **Bug bar (P0):** a finding that reaches a crown jewel starts at High severity, whatever its CVSS score.
- **Logging (P2):** Restricted values are never logged; Confidential values are logged only as IDs.
- **Vendors (P1):** each vendor review lists which data types from this table leave Duebird.
- **Review cadence:** updated whenever a feature adds a new data type or a new place data is stored.
