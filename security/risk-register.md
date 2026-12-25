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

### RA-004 — A credit note and a refund can both give back the same money

| Field | Value |
|---|---|
| Finding or requirement | SC-CRN-1.3; threat T-MON-09; attack tree AT-1; AB-64 |
| Severity | High. Direct financial loss for a tenant (bug bar definition and crown jewel 1). No CVSS score: every request is allowed, so nothing in CVSS describes it. |
| Description | Refunds are capped by what was paid, and credit notes by the invoice total. Each rule is right, but nothing adds them up. On a paid invoice of 1,000, an accountant can issue a credit note of 1,000, which becomes customer credit, and also refund 1,000. |
| Reason for accepting | A correct fix needs one ledger of everything given back per invoice, shared by refunds, credit notes and customer credit. That changes the data model, and the product manager needs refunds and credit notes in the first release. |
| Compensating controls | Refunds need MFA in the current session. At most 20 refunds and 50 credit notes a day per organization. Both are audited. **Reconciliation doesn't catch this,** because the provider's records and ours agree. |
| Owner | Tech lead |
| Approved by | Engineering manager and product manager (High: both required) |
| AppSec recommendation | **Fix now.** Overruled. If accepted, add a daily report of invoices that have both a refund and a credit note. |
| Accepted on | 2026-12-23 |
| Expires on | 2027-01-22 (30-day maximum for High) |
| Status | Active |

### RA-005 — Referral credit can be farmed

| Field | Value |
|---|---|
| Finding or requirement | AB-51; threat T-MON-11; attack tree AT-3; P1 review decision 1 |
| Severity | Medium. Costs Duebird future revenue rather than cash, because credit can't be withdrawn. |
| Description | A script signs up organizations with disposable emails, sends one invoice from each, and collects referral credit. Every request is legitimate. |
| Reason for accepting | The product manager wants real data before adding friction to the launch growth experiment. |
| Compensating controls | 5 signups per IP per hour; an alert at 50 signups an hour across the platform; weekly manual review of referral credit. |
| Owner | Product manager |
| Approved by | Engineering manager |
| AppSec recommendation | Accept with conditions: cap credit per referrer per month |
| Accepted on | 2026-12-23. Decided on 2026-12-15 but never recorded here, and approved then by the product manager alone, which the policy doesn't allow for Medium. |
| Expires on | 2027-03-23 (90-day maximum for Medium) |
| Status | Active |

### RA-006 — Reminders can be sent to people who aren't customers

| Field | Value |
|---|---|
| Finding or requirement | AB-45; threat T-WRK-14; P1 review decision 2 |
| Severity | Low. Unwanted messages and harm to Duebird's sending reputation; no data exposed. |
| Description | An organization can create a "customer" with anyone's phone number or email and send reminders to them. There's no way to opt out. |
| Reason for accepting | An opt-out flow is planned with the email deliverability work. |
| Compensating controls | 3 extra recipients per reminder; 200 SMS a day per organization; the recipient limit for new organizations (SC-INV-2.2). |
| Owner | Product manager |
| Approved by | Tech lead |
| AppSec recommendation | Accept |
| Accepted on | 2026-12-23. Decided on 2026-12-15 but never recorded here. |
| Expires on | 2027-06-21 (180-day maximum for Low) |
| Status | Active |

### RA-007 — Images deploy by a mutable tag, not a signature

| Field | Value |
|---|---|
| Finding or requirement | SC-CICD-9.1; threat T-CICD-13, T-CICD-19; attack tree AT-7 (path D2) |
| Severity | High (CVSS v4 7.5, `CVSS:4.0/AV:A/AC:L/AT:N/PR:L/UI:N/VC:N/VI:H/VA:N/SC:N/SI:H/SA:N`). Changing what production runs is a pipeline-crown-jewel outcome, so the bug bar floor sets it at High, though the attacker needs push access to the registry first. |
| Description | The cluster deploys whatever the `staging` or `release` tag points to. Anyone who can push to the registry moves the tag, and production runs their image, with no signature to check that the image came from a reviewed build. |
| Reason for accepting | Signing needs a signing key, somewhere to keep it, and a verifier on every pull: about a week of work protecting a registry only our own runners can reach, for v1.0 on one machine. |
| Compensating controls | The pipeline deploys by the exact image **digest** it built, recorded per deploy, not by the moving tag (mitigate-now, SC-CICD-9.1 in part). The registry is private and reachable only from the platform and cluster networks. |
| Owner | Platform engineer |
| Approved by | Engineering manager and product manager (High: both required) |
| AppSec recommendation | Accept with conditions: deploy-by-digest is mandatory and non-negotiable; add signing before any multi-host or public deployment |
| Accepted on | 2026-12-25 |
| Expires on | 2027-01-24 (30-day maximum for High; one renewal allowed) |
| Status | Active |

### RA-008 — Pipeline logs are kept only in Gitea

| Field | Value |
|---|---|
| Finding or requirement | SC-CICD-10.1; threat T-CICD-14 |
| Severity | Medium (CVSS v4 5.3, `CVSS:4.0/AV:N/AC:L/AT:P/PR:H/UI:N/VC:N/VI:L/VA:N/SC:N/SI:L/SA:N`). Erasing the trail needs control of the forge already; it hides an intrusion rather than causing one. |
| Description | Job logs and audit events live only inside Gitea. Someone who takes over the forge, or an admin account, can delete a run, a repository, or a log and erase how they got in. |
| Reason for accepting | A tamper-proof log store is part of the monitoring work planned for P7, and adds a service and memory the single machine doesn't have for v1.0. |
| Compensating controls | Gitea admin is held by two service accounts whose scope is being reduced (T-CICD-04); the forge is on the private network only. |
| Owner | Platform engineer |
| Approved by | Engineering manager |
| AppSec recommendation | Accept with conditions: logs are forwarded to a store the pipeline's own accounts can't erase, as part of P7, before any production use beyond the pilot |
| Accepted on | 2026-12-25 |
| Expires on | 2027-03-25 (90-day maximum for Medium) |
| Status | Active |

### RA-009 — Self-registration stays open on the forge

| Field | Value |
|---|---|
| Finding or requirement | SC-CICD-2.1; threat T-CICD-03 |
| Severity | Medium (CVSS v4 5.1, `CVSS:4.0/AV:N/AC:L/AT:N/PR:N/UI:N/VC:L/VI:N/VA:N/SC:N/SI:N/SA:N`). An account alone grants no access; it's a starting point for other attacks, not an outcome. |
| Description | Anyone who can reach the forge can create an account (checked: `DISABLE_REGISTRATION = false`). The account can then probe the forge and any attack surface that assumes only staff have logins. |
| Reason for accepting | Single sign-on and managed accounts are a post-launch item; turning registration off now means hand-creating every account during the pilot. |
| Compensating controls | A new account can read and write **nothing** until an owner adds it to a team (mitigate-now): no repository, no package, no secret. The forge is on the private network only. |
| Owner | Platform engineer |
| Approved by | Engineering manager |
| AppSec recommendation | Accept with conditions: the empty-by-default rule is mandatory; close registration when SSO lands |
| Accepted on | 2026-12-25 |
| Expires on | 2027-03-25 (90-day maximum for Medium) |
| Status | Active |

### RA-010 — Runners are reused between jobs

| Field | Value |
|---|---|
| Finding or requirement | SC-CICD-5.2 (defence-in-depth part); threat T-CICD-07 (residual) |
| Severity | Medium (CVSS v4 5.0, `CVSS:4.0/AV:L/AC:L/AT:P/PR:L/UI:N/VC:L/VI:L/VA:N/SC:N/SI:N/SA:N`). With the socket gone and secrets split, a reused runner leaks caches and leftover files between jobs, not production keys. |
| Description | A runner keeps running between jobs and keeps its working files and caches. One job can leave something behind that the next job, perhaps from a different branch, picks up. |
| Reason for accepting | A fresh runner per job loses the cache and makes every build slower. It's worth doing, but it's defence-in-depth once the Critical causes (the Docker socket and shared secrets, T-CICD-07) are fixed, which they are in this phase. |
| Compensating controls | No host Docker socket (mitigate-now); build and deploy secrets are on separate runners (mitigate-now); build-job egress is limited (mitigate-now). |
| Owner | Platform engineer |
| Approved by | Engineering manager |
| AppSec recommendation | Accept: move to ephemeral runners when build-cache sharing can be kept; low urgency once the socket and secret split are done |
| Accepted on | 2026-12-25 |
| Expires on | 2027-03-25 (90-day maximum for Medium) |
| Status | Active |

### RA-011 — Staging and production share one cluster

| Field | Value |
|---|---|
| Finding or requirement | SC-CICD-7.3; threat T-CICD-16; [ADR-010](../docs/adr/ADR-010-kubernetes.md) |
| Severity | High (CVSS v4 7.0, `CVSS:4.0/AV:L/AC:H/AT:P/PR:L/UI:N/VC:H/VI:H/VA:N/SC:H/SI:H/SA:N`). A container escape or a cluster-admin mistake in staging reaches production; it needs a foothold in staging first, but the result crosses into the production crown jewel. |
| Description | Staging and production are two namespaces in one single-node kind cluster, sharing one kernel and one control plane. A container escape in staging, or a mistake made with cluster-admin, affects production too. The namespace wall is weaker than a separate-cluster wall. |
| Reason for accepting | ADR-010 already chose one cluster deliberately: a second cluster costs about 580 MB (measured) that the 16 GB machine doesn't have for v1.0. |
| Compensating controls | Network policies deny all traffic between the two namespaces (mitigate-now, SC-CICD-7.3); each namespace has its own service accounts and secrets; no workload runs with cluster-admin; the [cluster proves its network policies work](../docs/adr/ADR-010-kubernetes.md) at creation. |
| Owner | Platform engineer |
| Approved by | Engineering manager and product manager (High: both required) |
| AppSec recommendation | Accept with conditions: the staging-to-production boundary and what enforces it are named in the design; move to separate clusters before any multi-host deployment |
| Accepted on | 2026-12-25 |
| Expires on | 2027-01-24 (30-day maximum for High; one renewal allowed) |
| Status | Active |

## Closed

None yet.
