# 1. Tenant data

> **Model answer.** Doing the exercises? Draw and fill in your own first: [STRIDE guide](../../learn/p2/task-5-stride.md).

How members and integrations read and change one organization's data. The question throughout: **what stops organization A from touching organization B?**

## Data flow diagram

```mermaid
flowchart LR
  E1[/"E1 Member or<br/>integration"/]
  subgraph edge ["Edge"]
    P1(("P1 Edge<br/>proxy"))
  end
  subgraph app ["Application network"]
    P2(("P2 Session and<br/>membership check"))
    P3(("P3 Policy<br/>engine"))
    P4(("P4 Handlers and<br/>repository"))
    P5(("P5 File<br/>access"))
  end
  subgraph data ["Data stores"]
    D1[("D1 Tenant<br/>tables")]
    D2[("D2 Sessions")]
    D3[("D3 Files")]
  end
  E1 -- "request, session cookie or token" --> P1
  P1 -- "request, client IP" --> P2
  P2 -- "session ID" --> D2
  P2 -- "caller, organization, role" --> P3
  P3 -- "allow or deny" --> P4
  P4 -- "rows of one organization" --> D1
  P4 -- "file record" --> P5
  P5 -- "upload" --> D3
  P5 -- "signed link, 5 minutes" --> E1
  E1 -- "signed link" --> P1
  P1 -- "signed GET" --> D3
```

Squares with slanted sides are outside parties, circles are processes, cylinders are stores. Boxes are trust boundaries. Replies follow the same path back and aren't drawn unless they carry something new.

### Trust boundaries

| Boundary | What changes there | What crosses it |
|---|---|---|
| Internet to edge | Anyone can send anything | Requests, signed links |
| Edge to application | TLS ends; the client IP becomes trusted only if the edge set it | Forwarded requests |
| Application to data | The caller's identity is reduced to a database setting and a storage account | Queries, uploads |
| **Organization to organization** | Not a network line. It exists only in the membership check, the policy engine and the database policies, so nothing on the diagram enforces it by itself | Every request with an `orgId` |

## Coverage

Each cell is a threat number, or a letter for the reason there isn't one. `·` means the category doesn't apply to that kind of element: outside parties can be impersonated or deny things (S, R), processes can suffer all six, and stores can't be impersonated or gain rights (T, R, I, D).

| Element | What only it holds or does | S | T | R | I | D | E |
|---|---|---|---|---|---|---|---|
| **E1** Member or integration | A session cookie or an access token | 01 | · | 02 | · | · | · |
| **P1** Edge proxy | Sees every URL; decides which host and path go where | 03 | 04, 42 | a | 05 | 06 | 07 |
| **P2** Session and membership check | Turns a cookie and an `orgId` into a role | 08, 40 | b | c | d | 11 | 09, 10 |
| **P3** Policy engine (OPA) | The only place that says yes or no | 14 | 12 | e | f | 13 | 13 |
| **P4** Handlers and repository | Builds every query; sets the current organization | g | 15, 21, 38 | 20 | 16, 17, 36, 39 | 19, 41 | 18, 37, 38 |
| **P5** File access | Creates links that work without a login | h | 23 | i | 22 | 25 | 24 |
| **D1** Tenant tables | Every organization's rows, side by side | · | 26 | 26 | 27 | 28 | · |
| **D2** Sessions store | A live key to every signed-in account | · | 30 | j | 29 | 30 | · |
| **D3** File storage | Receipts and invoices as whole files | · | 32 | k | 31 | l | · |

**Reasons:** **a** The proxy takes no decisions a person could deny. **b** It changes nothing itself. Changing the session is a threat to D2 (T-TEN-30). **c** Sign-in and role decisions are logged by SC-X.9. **d** It returns only a role. What the store holds is T-TEN-29. **e** Denials are logged by the API (SC-X.9), not by OPA. **f** Its input is IDs and roles, no customer data. **g** It has no identity of its own towards users. Towards the database, its password is T-TEN-27. **h** Same process as P4. **i** Uploads and deletions are audited (T-TEN-02). **j** Sessions aren't evidence. Sign-ins are logged separately. **k** File actions are audited by the API. **l** Covered by T-TEN-25.

## Threats, per element

| ID | Element | STRIDE | Threat | Severity | Decision | Handled by |
|---|---|---|---|---|---|---|
| T-TEN-01 | E1 | S | A thief with a stolen session cookie sends requests from another computer and acts as the member until the session ends | High | Mitigate | SC-AUTH-3.1, SC-AUTH-3.2, SC-AUTH-3.3 |
| T-TEN-02 | E1 | R | A member voids an invoice or exports the customer list, then denies it | Medium | Mitigate | SC-X.8, SC-ORG-5.1 |
| T-TEN-03 | P1 | S | Someone on the member's network downgrades the first visit to HTTP and poses as Duebird | Medium | Mitigate | SC-WEB-1.2 |
| T-TEN-04 | P1 | T | A client sends its own forwarding header, so Duebird logs and rate-limits a false IP address | Medium | Mitigate | SC-REM-2.2 |
| T-TEN-05 | P1 | I | Pay links, invites and signed file links are written to access logs, so anyone who can read logs can open invoices and files of every organization | High | Mitigate | SC-X.16 |
| T-TEN-06 | P1 | D | A bot sends slow or oversized requests until members can't connect | Medium | Mitigate | SC-X.17 |
| T-TEN-07 | P1 | E | An attacker writes a path in a form the edge and the API read differently (letter case, encoded slash) and reaches a route the edge meant to block | High | Mitigate | SC-X.15, SC-ADM-1.1 |
| T-TEN-08 | P2 | S | A member of organization A changes the `orgId` in a request to organization B's | High | Mitigate | SC-ORG-4.1, SC-X.1 |
| T-TEN-09 | P2 | E | A removed member keeps working through an open session or a token issued before the removal | High | Mitigate | SC-ORG-3.2 |
| T-TEN-10 | P2 | E | A demoted owner keeps owner-level power through an API key they created | High | Mitigate | SC-ORG-3.3 |
| T-TEN-11 | P2 | D | The session store is down, so nobody can sign in or work | Medium | Mitigate | ADR-004 |
| T-TEN-12 | P3 | T | Someone inside the network uploads a policy through OPA's own API that allows everything | High | Mitigate | ADR-003 |
| T-TEN-13 | P3 | D, E | An attacker sends input that makes the policy engine time out, and the request is let through | High | Mitigate | SC-X.2 |
| T-TEN-14 | P3 | S | Another service on the network answers in place of the policy engine and says "allow" | High | Mitigate | ADR-003 |
| T-TEN-15 | P4 | T | A member adds a field such as `status: paid` to a request and the handler saves it | High | Mitigate | SC-X.4, SC-INV-1.2 |
| T-TEN-16 | P4 | I | A query forgets its organization filter and returns other organizations' rows | High | Mitigate | SC-X.3, ADR-002 |
| T-TEN-17 | P4 | I | `expand=createdBy` returns a colleague's private fields, such as sign-in details | Medium | Mitigate | SC-INV-3.2, SC-X.6 |
| T-TEN-18 | P4 | E | A member mixes another organization's invoice IDs into a bulk action, and only the first ID is checked | High | Mitigate | SC-INV-4.1 |
| T-TEN-19 | P4 | D | One organization runs huge searches that hold database connections and slow everyone down | Medium | Mitigate | SC-X.17 |
| T-TEN-20 | P4 | R | An attacker probes for access. The failed attempts are rolled back with the transaction, so nobody sees them | Medium | Mitigate | SC-X.9 |
| T-TEN-21 | P4 | T | A member puts SQL in the search or sort parameter and changes the query | High | Mitigate | SC-X.5, SC-INV-3.1 |
| T-TEN-22 | P5 | I | A member changes a file reference and gets a working link to another organization's receipt | High | Mitigate | SC-ATT-1.3 |
| T-TEN-23 | P5 | T | A member uploads a web page disguised as an image, and it runs in a colleague's browser | Medium | Mitigate | SC-ATT-1.1, SC-ATT-1.2, SC-ATT-1.3 |
| T-TEN-24 | P5 | E | A member uploads an infected PDF, and a colleague opens it on their own computer | Medium | Accept | RA-003, SC-ATT-1.4 |
| T-TEN-25 | P5 | D | A script uploads large files until storage is full | Low | Mitigate | SC-X.17 |
| T-TEN-26 | D1 | T, R | Someone who controls the API edits or deletes audit rows to hide a refund | High | Mitigate | SC-ORG-5.1, SC-ORG-5.3 |
| T-TEN-27 | D1 | I | A stolen backup or database password exposes every organization at once | High | Mitigate | RA-001, P3 platform work |
| T-TEN-28 | D1 | D | One organization's requests use up all database connections | Medium | Mitigate | SC-X.17 |
| T-TEN-29 | D2 | I | Someone who can read the session store copies a session ID and becomes that user | High | Mitigate | ADR-004 |
| T-TEN-30 | D2 | T, D | A flood of background jobs, or a `FLUSHALL`, wipes sessions and signs everyone out | Medium | Mitigate | ADR-004 |
| T-TEN-31 | D3 | I | A forwarded or leaked file link opens the file for a stranger | Medium | Mitigate | ADR-007 |
| T-TEN-32 | D3 | T | The worker's storage account overwrites receipts it only needed to read | Medium | Mitigate | ADR-007 |
| T-TEN-36 | P4 | I | An error message shows a stack trace, SQL or an internal address | Low | Mitigate | SC-X.7 |
| T-TEN-37 | P4 | E | An accountant changes their own role to owner | High | Mitigate | SC-ORG-3.1 |
| T-TEN-38 | P4 | E, T | A viewer edits a customer's email address, so future invoices go to someone else | Medium | Mitigate | SC-CUS-1.1 |
| T-TEN-39 | P4 | I | A deleted customer's personal data stays in tables, exports and backups | Medium | Mitigate | SC-CUS-1.2, P7 operations |
| T-TEN-40 | P2 | S | Someone opens a forwarded invite link and joins the organization in place of the invited person | High | Mitigate | SC-ORG-2.1 |
| T-TEN-41 | P4 | D | An owner's account sends invites to thousands of strangers, and Duebird's email gets blocked | Low | Mitigate | SC-ORG-2.2 |
| T-TEN-42 | P1 | T | A malicious page shows Duebird in a hidden frame and tricks the member into clicking "Refund" | Medium | Mitigate | SC-WEB-1.2 |

## Threats, per interaction

A second pass over flows that cross a trust boundary, looking for threats that exist only between two parts.

| ID | Flow | STRIDE | Threat | Severity | Decision | Handled by |
|---|---|---|---|---|---|---|
| T-TEN-33 | Member's browser → edge → API | T, E | A malicious website the member visits sends requests to Duebird with the member's cookie, or reads the replies | High | Mitigate | SC-WEB-1.1, SC-AUTH-3.2 |
| T-TEN-34 | Membership check → policy engine | E | The API passes on a role taken from the request instead of the one it looked up. OPA gives a correct answer to a false question | High | Mitigate | SC-X.1, SC-ORG-4.1 |
| T-TEN-35 | Repository → tenant tables | I | A pooled connection still carries the previous request's organization | High | Mitigate | ADR-002, SC-X.3 |
