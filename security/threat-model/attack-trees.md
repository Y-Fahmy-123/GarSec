# Attack trees

> **Model answer.** Doing the exercises? Draw your own first: [attack tree guide](../../learn/p2/task-6-attack-trees.md).

STRIDE starts from the parts of the system and finds single threats. An attack tree starts from what the attacker wants and shows **every way to get it**, including combinations of small problems.

## How to read them

- **OR:** any branch below is enough. **AND:** every branch below is needed.
- **Cost** is the attacker's effort. *Low:* an account and a browser. *Medium:* preparation, skill or some luck. *High:* already inside, or a stolen secret.
- **Red** steps are open: nothing stops them, or we accepted the risk. **Green** steps are cut by the control named on them, **once that control is built**. Grey steps are only structure, or wait for a later phase.

Our data classification asks for an attack tree for each crown jewel. The delivery pipeline (crown jewel 4) is now built in P3: its tree is [AT-7](#at-7--run-attacker-code-in-production), and its full threat model is in [`pipeline/`](pipeline/README.md).

## AT-1 — Get a refund that isn't owed

*Crown jewel 1*

```mermaid
flowchart TB
  G["Get money back<br/>that isn't owed"]:::goal
  G --> O{{"OR"}}
  O --> A["Use rules that don't know<br/>about each other"]:::step
  O --> B["Refund more<br/>than was paid"]:::step
  O --> C["Make the worker<br/>pay by itself"]:::step
  O --> D["Use someone<br/>else's rights"]:::step
  A --> A0{{"AND"}}
  A0 --> A1["Issue a credit note<br/>on a paid invoice<br/>cost: low"]:::open
  A0 --> A2["Refund the same payment<br/>cost: low"]:::open
  B --> B1["Send many refunds at once<br/>cost: low<br/>cut by SC-RFD-1.1"]:::cut
  B --> B2["Crash the job after paying<br/>cost: medium<br/>cut by SC-X.13"]:::cut
  C --> C0{{"AND"}}
  C0 --> C1["Get write access<br/>to the queue<br/>cost: high"]:::cut
  C0 --> C2["Add a refund job<br/>cut by SC-X.14"]:::cut
  D --> D0{{"AND"}}
  D0 --> D1["Take over an<br/>accountant's session<br/>cost: medium"]:::step
  D0 --> D2["Pass the MFA check<br/>cost: high<br/>SC-RFD-1.3"]:::cut
  classDef goal fill:#1f3a5f,color:#fff,stroke:#1f3a5f
  classDef open fill:#f8d7da,color:#5c1a21,stroke:#c0392b,stroke-width:2px
  classDef cut fill:#e3efe6,color:#1e4d2b,stroke:#5a9367
  classDef step fill:#f4f4f4,color:#222,stroke:#999
```

**Cheapest path:** a dishonest accountant issues a credit note for a paid invoice and refunds the payment (T-MON-09). It needs no hacking, passes every check, and reconciliation can't see it, because the provider's records and ours agree.

**The cut that matters most:** one rule for everything given back on an invoice (SC-CRN-1.3). AppSec asked for it now. The engineering and product managers accepted the risk for 30 days ([RA-004](../risk-register.md)).

**What STRIDE missed:** nothing in the element-by-element pass looks wrong with refunds, and nothing looks wrong with credit notes. The attack appears only when you start from the goal and ask for *every* way to reach it.

## AT-2 — Get an invoice marked paid without paying

*Crown jewel 1*

```mermaid
flowchart TB
  G["Invoice marked paid,<br/>no money sent"]:::goal
  G --> O{{"OR"}}
  O --> A["Lie as the<br/>payment provider"]:::step
  O --> B["Pay less than<br/>the invoice"]:::step
  O --> C["Change the<br/>record directly"]:::step
  O --> D["Convince the business<br/>it was paid"]:::step
  A --> A1["Send an unsigned event<br/>cost: low<br/>cut by SC-PAY-2.1"]:::cut
  A --> A2["Steal the webhook secret<br/>cost: high<br/>P3 secrets store"]:::cut
  A --> A3["Replay a real event<br/>cost: low<br/>cut by SC-PAY-2.2"]:::cut
  B --> B1["Change the checkout amount<br/>cost: low<br/>cut by SC-PAY-1.1"]:::cut
  C --> C1["Add status: paid<br/>to a request<br/>cost: low<br/>cut by SC-X.4"]:::cut
  C --> C2["Issue a credit note<br/>for the full amount<br/>cost: low, needs<br/>an accountant"]:::open
  D --> D1["Open the success page<br/>by hand<br/>cost: low<br/>cut by ADR-001"]:::cut
  D --> D2["Send a fake webhook to<br/>the business's own system<br/>cost: medium<br/>cut by SC-WHK-1.2"]:::cut
  classDef goal fill:#1f3a5f,color:#fff,stroke:#1f3a5f
  classDef open fill:#f8d7da,color:#5c1a21,stroke:#c0392b,stroke-width:2px
  classDef cut fill:#e3efe6,color:#1e4d2b,stroke:#5a9367
  classDef step fill:#f4f4f4,color:#222,stroke:#999
```

**Cheapest path left:** an accountant writes off a friend's invoice with a credit note. This is allowed by design, because discounts are a normal part of business. The controls are the audit log and the daily limit, not a block.

**The cut that matters most:** checking the signature **and** the amount of every event (SC-PAY-2.1, SC-PAY-2.2).

**Worth noticing:** path D never touches Duebird's records. The victim's belief is the target.

## AT-3 — Farm referral credit

*Business abuse*

```mermaid
flowchart TB
  G["Collect referral credit<br/>without real referrals"]:::goal
  G --> N{{"AND"}}
  N --> A["Create many<br/>organizations"]:::step
  N --> B["Make each one<br/>look active"]:::step
  N --> C["Stay unnoticed"]:::step
  A --> A0{{"AND"}}
  A0 --> A1["Get disposable emails<br/>cost: low"]:::open
  A0 --> A2["Stay under 5 signups<br/>per IP per hour<br/>cost: low"]:::open
  B --> B1["Send one invoice<br/>to yourself<br/>cost: low"]:::open
  C --> C1["Avoid the weekly<br/>manual review<br/>cost: low"]:::open
  classDef goal fill:#1f3a5f,color:#fff,stroke:#1f3a5f
  classDef open fill:#f8d7da,color:#5c1a21,stroke:#c0392b,stroke-width:2px
  classDef cut fill:#e3efe6,color:#1e4d2b,stroke:#5a9367
  classDef step fill:#f4f4f4,color:#222,stroke:#999
```

**Cheapest path:** the only path, and every step is cheap. All of it can be scripted, and every request is legitimate.

**The cut that matters most:** give credit only when a referred organization is paid by a real customer. The product manager rejected this in P1; it's now recorded properly as [RA-005](../risk-register.md).

**Worth noticing:** an AND tree is only as strong as its strongest step. Here no step is strong, so one good control anywhere would break the attack.

## AT-4 — Read another organization's data

*Crown jewel 2*

```mermaid
flowchart TB
  G["Read another<br/>organization's data"]:::goal
  G --> O{{"OR"}}
  O --> A["Ask the API<br/>for it"]:::step
  O --> B["Make the worker<br/>fetch it"]:::step
  O --> C["Sign in as<br/>someone who can"]:::step
  O --> D["Take it from<br/>storage or logs"]:::step
  A --> A1["Change IDs in single or<br/>bulk requests<br/>cost: low<br/>cut by SC-ORG-4.1, SC-INV-4.1"]:::cut
  A --> A2["Find a query with<br/>no organization filter<br/>cost: medium<br/>cut by ADR-002"]:::cut
  B --> B1["Put SQL in a saved report<br/>cost: medium<br/>cut by SC-RPT-1.2, ADR-002"]:::cut
  B --> B0{{"AND"}}
  B0 --> B2["Reach the queue through<br/>a webhook address<br/>cost: medium<br/>cut by SC-WHK-1.1"]:::cut
  B0 --> B3["Run code through<br/>a pickle message<br/>cost: low<br/>cut by SC-X.10"]:::cut
  C --> C1["Use your own identity<br/>provider<br/>cost: low<br/>cut by SC-SSO-1.4"]:::cut
  C --> C2["Phish a staff member<br/>cost: medium<br/>cut by SC-ADM-1.2"]:::cut
  D --> D1["Read tokens in<br/>access logs<br/>cost: medium<br/>cut by SC-X.16"]:::cut
  D --> D2["Steal a backup or<br/>database password<br/>cost: high<br/>P3"]:::step
  classDef goal fill:#1f3a5f,color:#fff,stroke:#1f3a5f
  classDef open fill:#f8d7da,color:#5c1a21,stroke:#c0392b,stroke-width:2px
  classDef cut fill:#e3efe6,color:#1e4d2b,stroke:#5a9367
  classDef step fill:#f4f4f4,color:#222,stroke:#999
```

**Cheapest path if the controls are built as designed:** stealing a backup or a database password. Protection for both belongs to P3 and doesn't exist yet.

**The cut that matters most:** row-level security that also covers the worker (ADR-002). It sits under three separate paths, so one mistake above it no longer exposes data.

**Worth noticing:** path B0 joins two findings that look moderate on their own. Together they reach every organization. Rate the chain, not the links.

## AT-5 — Act as a staff member or another user

*Crown jewel 3*

```mermaid
flowchart TB
  G["Act as someone<br/>you're not"]:::goal
  G --> O{{"OR"}}
  O --> A["Beat the<br/>sign-in"]:::step
  O --> B["Get a trusted party<br/>to vouch for you"]:::step
  O --> C["Steal or make<br/>a session or token"]:::step
  O --> D["Give yourself<br/>an account"]:::step
  A --> A1["Reuse leaked passwords<br/>cost: low<br/>cut by SC-AUTH-1.1, MFA"]:::cut
  A --> A2["Phish a customer's password<br/>and code together<br/>cost: medium"]:::open
  A --> A3["Phish a staff member<br/>cost: medium<br/>cut by SC-ADM-1.2"]:::cut
  B --> B1["Claim their email through<br/>your own provider<br/>cost: low<br/>cut by SC-SSO-1.1"]:::cut
  B --> B2["Set a new password from<br/>a provider's session<br/>cost: low<br/>cut by ADR-005"]:::cut
  C --> C1["Predict a magic link<br/>cost: medium<br/>cut by SC-AUTH-2.1"]:::cut
  C --> C2["Steal the signing key<br/>cost: high<br/>P3"]:::step
  D --> D1["Open Keycloak's public<br/>admin console<br/>cost: medium<br/>cut by SC-ADM-1.3"]:::cut
  classDef goal fill:#1f3a5f,color:#fff,stroke:#1f3a5f
  classDef open fill:#f8d7da,color:#5c1a21,stroke:#c0392b,stroke-width:2px
  classDef cut fill:#e3efe6,color:#1e4d2b,stroke:#5a9367
  classDef step fill:#f4f4f4,color:#222,stroke:#999
```

**Cheapest path left:** phishing a **customer's** password and code at the same time. App codes don't stop this; passkeys do. Staff must use passkeys. Customers can't be forced to in v1.0, so what one stolen session can do is limited instead (SC-RFD-1.3, SC-AUTH-3.5).

**The cut that matters most:** keeping Keycloak's admin console off the internet (SC-ADM-1.3). It's one routing rule, and without it a single password gives the attacker every account.

**Worth noticing:** path B2 was found by an experiment (spike 4), not by thinking. Our own fix from the design meeting would have left it open.

## AT-6 — Hide who did it

*Crown jewel 5*

```mermaid
flowchart TB
  G["Do harm without<br/>being identified"]:::goal
  G --> O{{"OR"}}
  O --> A["Act under<br/>another name"]:::step
  O --> B["Leave<br/>no record"]:::step
  O --> C["Remove the<br/>record"]:::step
  A --> A1["Act while impersonating<br/>cost: low, staff<br/>cut by SC-ORG-5.2"]:::cut
  A --> A2["Sign in as your own<br/>employee through your<br/>own provider<br/>cost: low, owner<br/>shown by SC-X.8"]:::cut
  A --> A3["Use a shared API key<br/>cost: low<br/>key name is logged"]:::open
  B --> B1["Only try things that fail<br/>cost: low<br/>cut by SC-X.9"]:::cut
  B --> B2["Make audit writes fail<br/>cost: high<br/>cut by SC-X.8"]:::cut
  C --> C1["Delete rows through the API<br/>cost: medium<br/>cut by SC-ORG-5.1"]:::cut
  C --> C2["Delete rows as the<br/>database owner<br/>cost: high<br/>cut by SC-ORG-5.3"]:::cut
  classDef goal fill:#1f3a5f,color:#fff,stroke:#1f3a5f
  classDef open fill:#f8d7da,color:#5c1a21,stroke:#c0392b,stroke-width:2px
  classDef cut fill:#e3efe6,color:#1e4d2b,stroke:#5a9367
  classDef step fill:#f4f4f4,color:#222,stroke:#999
```

**Cheapest path left:** an API key used by several people. The log names the key, not the person. We accept this as how integrations work, and the owner who created the key is recorded.

**The cut that matters most:** a copy of every audit event outside the application's reach (SC-ORG-5.3). It's the only control that works against someone who controls the database.

**Worth noticing:** in path A2 the attacker is the *customer*. The person harmed is their own employee.

## AT-7 — Run attacker code in production

*Crown jewel 4. Built in P3; see the [pipeline threat model](pipeline/README.md).*

```mermaid
flowchart TB
  G["Attacker code<br/>running in production"]:::goal
  G --> O{{"OR"}}
  O --> A["Ship it through<br/>the normal path"]:::step
  O --> B["Take over<br/>the runner"]:::step
  O --> C["Take over<br/>Gitea"]:::step
  O --> D["Swap the<br/>artifact"]:::step
  A --> A1["Push to release/*,<br/>which deploys to prod<br/>cost: low, developer<br/>cut by SC-CICD-1.1"]:::cut
  A --> A2["Poison a build: rewrite<br/>the Makefile in a PR<br/>cost: low, developer<br/>cut by SC-CICD-4.1"]:::cut
  A --> A3["Run a fork PR's workflow<br/>on a label (CVE-2026-94205)<br/>cost: medium<br/>cut by SC-CICD-4.2"]:::cut
  B --> B1["Any job → Docker socket<br/>→ root on the runner host<br/>→ prod kubeconfig<br/>cost: low, developer<br/>cut by SC-CICD-7.1, 5.2"]:::cut
  B --> B2["Old runner image: host<br/>namespace escape<br/>cost: medium<br/>cut by SC-CICD-7.2"]:::cut
  C --> C0{{"OR"}}
  C0 --> C1["Self-register, then find<br/>a path to a bot token<br/>cost: medium<br/>cut by SC-CICD-2.1"]:::cut
  C0 --> C2["Use a leaked admin<br/>bot token<br/>cost: high<br/>cut by SC-CICD-2.2"]:::cut
  C0 --> C3["Use a stale contractor<br/>token<br/>cost: medium<br/>cut by SC-CICD-2.3"]:::cut
  D --> D1["Shadow duebird-pdf-common<br/>on public PyPI<br/>cost: low<br/>cut by SC-CICD-3.1"]:::cut
  D --> D2["Move the mutable<br/>release tag<br/>cost: medium<br/>cut by SC-CICD-9.1"]:::cut
  classDef goal fill:#1f3a5f,color:#fff,stroke:#1f3a5f
  classDef open fill:#f8d7da,color:#5c1a21,stroke:#c0392b,stroke-width:2px
  classDef cut fill:#e3efe6,color:#1e4d2b,stroke:#5a9367
  classDef step fill:#f4f4f4,color:#222,stroke:#999
```

**Cheapest path:** a developer pushes to `release/*` (T-CICD-01). No hacking: the branch is built to deploy to production, and one person can push it. A close second needs no deploy rights at all — any job reaches the host Docker socket and, through it, the production kubeconfig (T-CICD-07).

**The cut that matters most:** scope every secret to the job that uses it (SC-CICD-6.1) and keep the production key off the shared runner (SC-CICD-5.2). It closes branch B and blunts A, because a poisoned build can no longer read production's keys.

**Worth noticing:** every leaf is green here, but none of the controls exist yet — the pipeline isn't built. In P2's trees, green meant "cut once the control is built." Here it means "cut *if* step 3 agrees to build it." That's the whole purpose of the next meeting: this tree is red until the risk register says otherwise.
