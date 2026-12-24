# 0. The whole system (level 0)

> **Model answer.** Doing the exercises? Draw your own first: [data flow diagram guide](../../learn/p2/task-4-data-flow-diagrams.md).

**"Level" means how far you've zoomed in, like a map.** Level 0 is the whole country: every main part of Duebird on one page. Level 1 is a city: one part, opened up to show what's inside. It says nothing about severity or importance.

This page shows who talks to Duebird, what data moves, and where trust changes. The five numbered diagrams each zoom into one part of it.

```mermaid
flowchart LR
  M[/"Member"/]
  PY[/"Payer"/]
  I[/"Integration"/]
  S[/"Staff"/]
  IDP[/"Tenant's identity<br/>provider"/]
  subgraph edge ["Edge"]
    EP(("Edge<br/>proxy"))
  end
  subgraph app ["Application network"]
    API(("API with policy<br/>engine"))
    KC(("Keycloak"))
    WG(("General<br/>worker"))
    WM(("Money<br/>worker"))
    FL(("Job<br/>dashboard"))
  end
  subgraph iso ["Isolated network"]
    R(("PDF<br/>renderer"))
  end
  subgraph data ["Data stores"]
    PG[("Tenant tables")]
    KDB[("Accounts and<br/>credentials")]
    RS[("Sessions")]
    RJ[("Job queues")]
    F[("Files")]
  end
  PP[/"Payment<br/>provider"/]
  V[/"Tax, SMS and<br/>email vendors"/]
  W[/"Customer's<br/>webhook endpoint"/]
  M -- "invoices, refunds, files, password" --> EP
  PY -- "pay token" --> EP
  I -- "API key, invoice data" --> EP
  S -- "passkey, search, reason" --> EP
  IDP -- "signed identity" --> EP
  PP -- "signed payment event" --> EP
  EP -- "requests" --> API
  EP -- "sign-in requests" --> KC
  EP -- "staff only" --> FL
  EP -- "signed file link" --> F
  KC -- "ID token" --> API
  KC -- "password hashes, MFA secrets" --> KDB
  API -- "tenant rows, audit events" --> PG
  API -- "session IDs" --> RS
  API -- "job name, row ID" --> RJ
  API -- "uploads" --> F
  API -- "checkout amount" --> PP
  RJ -- "job name, row ID" --> WG
  RJ -- "refund ID" --> WM
  RJ -- "job states" --> FL
  WG -- "tenant rows" --> PG
  WG -- "PDFs, reports, exports" --> F
  WG -- "invoice HTML" --> R
  WG -- "messages, addresses" --> V
  WG -- "signed events" --> W
  WM -- "payments, refunds" --> PG
  WM -- "refund, amount" --> PP
```

The scheduler, which adds timed jobs to the queues, is drawn with the workers here and separately in diagram 5. Card details go from the payer straight to the payment provider and never enter Duebird ([ADR-001](../../docs/adr/ADR-001-no-card-data.md)).

## Trust boundaries

| # | Boundary | What changes there | Flows that cross it | Zoomed in |
|---|---|---|---|---|
| 1 | Internet to edge | Anyone can send anything | Everything from members, payers, integrations | [1](1-tenant-data.md) |
| 2 | Edge to application | TLS ends. The API can trust the client address only if the edge set it | Forwarded requests | [1](1-tenant-data.md) |
| 3 | Application to data | A person's identity becomes a database setting or an account name | Queries, session lookups, uploads | [1](1-tenant-data.md) |
| 4 | **Organization to organization** | Two customers share every component. No line on the diagram separates them | Every request and every job | [1](1-tenant-data.md), [5](5-worker-queue.md) |
| 5 | Tenant's provider to Duebird | The tenant decides what its provider says | Signed identities | [4](4-identity.md) |
| 6 | Payment provider to Duebird | A message from outside decides whether money arrived | Payment events | [2](2-money.md) |
| 7 | API to workers | The user is gone. Only a row ID crosses | Jobs | [2](2-money.md), [5](5-worker-queue.md) |
| 8 | Worker to renderer | Customers' content meets a full browser | HTML, PDF | [5](5-worker-queue.md) |
| 9 | Duebird to outside addresses | Some are chosen by customers; all can reply with anything | Webhooks, vendor calls | [5](5-worker-queue.md) |
| 10 | Staff to customers' data | A person with no relationship to the customer reads their records | Lookup, impersonation | [3](3-staff.md) |

**Boundary 4 is the one most people leave out**, because it isn't a network line. It's also where Duebird's second crown jewel sits.

## Assumptions

If one of these turns out to be wrong, the model has to be checked again.

1. The host machine, Docker and the internal network aren't controlled by an attacker. Internal traffic is unencrypted (RA-001).
2. The payment provider signs its events correctly, and signs them again with a fresh timestamp when it retries.
3. Keycloak's tables are in their own database, with an account that no other service uses. P3 must build it this way (T-IDN-23).
4. Secrets come from a secrets store, not from files in the repository. P3 builds it.

## Not in this model

- **The delivery pipeline** (code to production). It's crown jewel 4, but it doesn't exist yet. It gets its own model in P3.
- **Privacy threats** that aren't security threats, such as keeping data too long. See the [P1 privacy review](../../docs/01-requirements/README.md).
