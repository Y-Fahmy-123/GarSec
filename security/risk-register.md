# Duebird — Risk Register

Accepted risks, under [`docs/00-inception/risk-acceptance-policy.md`](../docs/00-inception/risk-acceptance-policy.md). Closed and expired entries stay in the file.

## Active

### RA-001 — Plaintext traffic between internal services

| Field | Value |
|---|---|
| Finding or requirement | ASVS V12.3.1, V12.3.3, V12.3.4 |
| Severity | High (CVSS v4 7.4, `CVSS:4.0/AV:A/AC:L/AT:P/PR:L/UI:N/VC:H/VI:H/VA:N/SC:N/SI:N/SA:N`). Exploiting it needs a foothold on the container network first, but the traffic carries database credentials and tenant data, so the bug bar's crown jewel floor sets it at High. |
| Description | TLS terminates at the edge proxy. Traffic between the API, worker, database, Redis, object storage, and Keycloak travels unencrypted on the private container network. Anyone who gets code running on that network can read and change it. |
| Reason for accepting | Duebird runs as a self-contained environment on one machine. Running and rotating internal certificates for every service adds setup work and memory on a 16 GB laptop, for protection against an attacker who already has a foothold inside. |
| Compensating controls | Internal services listen only on the private network, never on the host. Every service authenticates its clients (V13.2.1). Database and Redis credentials are unique per service. |
| Owner | Platform engineer |
| Approved by | Engineering manager and product manager (High: both required) |
| AppSec recommendation | Accept with conditions: revisit before any deployment beyond a single host |
| Accepted on | 2026-12-15 |
| Expires on | 2027-01-14 (30-day maximum for High; one renewal allowed) |
| Status | Active |

### RA-002 — Viewers may defer MFA enrolment

| Field | Value |
|---|---|
| Finding or requirement | ASVS V6.3.3 |
| Severity | Medium (CVSS v4 6.3, `CVSS:4.0/AV:N/AC:L/AT:P/PR:N/UI:N/VC:L/VI:N/VA:N/SC:N/SI:N/SA:N`). Takeover needs a password or inbox already compromised elsewhere, and a viewer account reads one tenant's data but can't change it or move money. |
| Description | Owners, accountants, and staff must enrol MFA at first sign-in. Viewers can postpone enrolment for up to 14 days after joining, so a viewer account protected only by a password or magic link can be taken over through credential stuffing or a stolen email inbox. |
| Reason for accepting | The product manager showed that forcing MFA on read-only invitees during onboarding hurts activation, which is v1.0's main product goal. Viewers can't change data, move money, or invite others. |
| Compensating controls | Credential stuffing protection on sign-in (V6.3.1). Viewers are blocked from exports and from the API until MFA is enrolled. After 14 days the account is locked until enrolment. |
| Owner | Product manager |
| Approved by | Engineering manager |
| AppSec recommendation | Accept with conditions: the 14-day limit and the export and API blocks are mandatory |
| Accepted on | 2026-12-15 |
| Expires on | 2027-03-15 |
| Status | Active |

### RA-003 — Uploaded files aren't scanned for malware

| Field | Value |
|---|---|
| Finding or requirement | ASVS V5.4.3; architecture review 007-F4; AB-58 |
| Severity | Medium (CVSS v4 6.3, `CVSS:4.0/AV:N/AC:L/AT:N/PR:L/UI:A/VC:N/VI:N/VA:N/SC:H/SI:H/SA:H`). The attacker needs an account that can upload to the same organization, and the victim has to download and open the file. |
| Description | An owner or accountant, or someone using their account, uploads an infected PDF or image as a receipt. A colleague downloads and opens it on their own computer. |
| Reason for accepting | A scanner needs over 1 GB of memory, too much for the single 16 GB machine v1.0 runs on. |
| Compensating controls | Only JPEG, PNG and PDF are accepted, checked by content (SC-ATT-1.1). Files are always downloaded, never opened inside Duebird (SC-ATT-1.3). Only members of the same organization can reach them. |
| Owner | Tech lead |
| Approved by | Engineering manager |
| AppSec recommendation | Accept with conditions: scanning is added before any deployment beyond a single machine |
| Accepted on | 2026-12-22 |
| Expires on | 2027-03-22 (90-day maximum for Medium) |
| Status | Active |

## Closed

None yet.
