# 3. Staff

> **Model answer.** Doing the exercises? Draw and fill in your own first: [STRIDE guide](../../learn/p2/task-5-stride.md).

Support tools. Staff can see every organization, so **one staff account is worth more to an attacker than any customer account.**

## Data flow diagram

```mermaid
flowchart LR
  E1[/"E1 Staff member"/]
  subgraph staffnet ["Staff network"]
    P1(("P1 Staff sign-in<br/>and Keycloak admin"))
    P4(("P4 Job<br/>dashboard"))
  end
  subgraph api ["API, staff routes"]
    P2(("P2 Organization<br/>lookup"))
    P3(("P3 Impersonation"))
  end
  D1[("D1 Audit log")]
  D2[("D2 All tenants'<br/>data")]
  D3[("D3 Job queue")]
  D4[("D4 Separate<br/>log store")]
  E1 -- "passkey" --> P1
  P1 -- "staff session" --> P2
  E1 -- "search, reason" --> P2
  E1 -- "user, organization, reason" --> P3
  P2 -- "organization details" --> D2
  P3 -- "read-only view as the user" --> D2
  P2 -- "who looked at what" --> D1
  P3 -- "staff member and user" --> D1
  D1 -- "copy within a minute" --> D4
  D3 -- "job names, states" --> P4
  P4 -- "job names, states" --> E1
```

Squares with slanted sides are outside parties, circles are processes, cylinders are stores. Boxes are trust boundaries. Replies follow the same path back and aren't drawn unless they carry something new.

### Trust boundaries

| Boundary | What changes there | What crosses it |
|---|---|---|
| Internet to staff network | Location is a second layer, never proof of identity | Staff browser traffic |
| Customer to staff | Separate realm, session cookie and routes | Staff session |
| **Staff to a tenant's data** | A person with no relationship to the customer reads their records | Lookup, impersonation |
| Application to log store | Evidence leaves the reach of whoever controls the application | Copies of audit events |

## Coverage

Each cell is a threat number, or a letter for the reason there isn't one. `·` means the category doesn't apply to that kind of element: outside parties can be impersonated or deny things (S, R), processes can suffer all six, and stores can't be impersonated or gain rights (T, R, I, D).

| Element | What only it holds or does | S | T | R | I | D | E |
|---|---|---|---|---|---|---|---|
| **E1** Staff member | Access to every organization | 01, 05 | · | 03 | · | · | · |
| **P1** Staff sign-in and Keycloak admin | Can create accounts and change how everyone signs in | 02 | a | b | c | 15 | 02 |
| **P2** Organization lookup | Searches across organizations | 04 | d | e | 06 | f | 04 |
| **P3** Impersonation | Makes one person look like another, on purpose | 09 | 07 | g | 08 | h | 07 |
| **P4** Job dashboard | A window into every job | i | 11 | j | 10 | 11 | 11 |
| **D1** Audit log | The only record of who really acted | · | 12 | 12 | 14 | 13 | · |

**Reasons:** **a** Changing sign-in settings is T-STF-02. **b** Keycloak records admin events; keeping them is a P7 task. **c** It lists staff names only. Taking control is T-STF-02. **d** Lookup is read-only. **e** See T-STF-03 and T-STF-06. **f** A few staff users; a statement limit applies (SC-X.17). **g** See T-STF-03. **h** If impersonation is down, support is slower and nothing else breaks. **i** The staff sign-in protects it (T-STF-02). **j** It takes no actions once control is disabled (T-STF-11).

Tenants' data (D2), the job queue (D3) and the log store (D4) are drawn for context. D2 is analysed in [tenant data](1-tenant-data.md) and D3 in [worker and queue](5-worker-queue.md). D4 is built in P7; T-STF-17 is its requirement.

## Threats, per element

| ID | Element | STRIDE | Threat | Severity | Decision | Handled by |
|---|---|---|---|---|---|---|
| T-STF-01 | E1 | S | A support agent types a password and code into a fake sign-in page. The attacker uses them at once and reaches every organization | Critical | Mitigate | SC-ADM-1.2 |
| T-STF-02 | P1 | E, S | Keycloak's admin console answers on the public `auth.` host. One guessed or leaked admin password lets an attacker create a staff account | Critical | Mitigate | SC-ADM-1.3 |
| T-STF-03 | E1 | R | A staff member looks through a customer's data while impersonating, and the log blames the customer | High | Mitigate | SC-ORG-5.2, SC-ADM-2.2 |
| T-STF-04 | P2 | S, E | A customer calls a staff route with an ordinary session, because only the network rule protects it | Critical | Mitigate | SC-ADM-1.1, SC-X.15 |
| T-STF-05 | E1 | S | Someone who left the company still has a working staff account | High | Mitigate | P7 operations |
| T-STF-06 | P2 | I | A curious agent browses customers nobody asked about | Medium | Mitigate | ADR-008, SC-X.8 |
| T-STF-07 | P3 | E, T | An agent refunds money while viewing as an accountant | High | Mitigate | SC-ADM-2.1 |
| T-STF-08 | P3 | I | An agent impersonates an accountant who works for several businesses and sees them all | High | Mitigate | SC-ADM-2.3 |
| T-STF-09 | P3 | S | An impersonation session is still open an hour later, or survives sign-out | Medium | Mitigate | SC-AUTH-3.4, SC-ADM-2.2 |
| T-STF-10 | P4 | I | The dashboard shows job arguments or error text containing links, tokens or customer data | High | Mitigate | SC-ADM-3.1, SC-ADM-3.2, SC-ADM-3.3 |
| T-STF-11 | P4 | T, D, E | Someone with dashboard access cancels refund or webhook jobs | Medium | Mitigate | SC-ADM-3.3 |
| T-STF-12 | D1 | T, R | An administrator with the database owner's password deletes audit rows | High | Mitigate | SC-ORG-5.3 |
| T-STF-13 | D1 | D | Audit writes fail, and actions continue with no record | Medium | Mitigate | SC-X.8 |
| T-STF-14 | D1 | I | An agent writes private notes in the "reason" field, not knowing that the customer can read it | Low | Mitigate | P4 implementation |
| T-STF-15 | P1 | D | An attacker locks every staff account by failing sign-ins during an incident | Low | Mitigate | SC-AUTH-1.3, SC-ADM-1.2 |

## Threats, per interaction

A second pass over flows that cross a trust boundary, looking for threats that exist only between two parts.

| ID | Flow | STRIDE | Threat | Severity | Decision | Handled by |
|---|---|---|---|---|---|---|
| T-STF-16 | Tenant's data → staff browser | E | A customer names their organization with a script. It runs when an agent opens the page, using the agent's staff session | Critical | Mitigate | SC-WEB-1.2, P4 implementation |
| T-STF-17 | Application → separate log store | T | Whoever takes over the application also changes the copy of the audit log | High | Mitigate | SC-ORG-5.3 |
