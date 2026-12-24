# 5. Worker and queue

> **Model answer.** Doing the exercises? Draw and fill in your own first: [STRIDE guide](../../learn/p2/task-5-stride.md).

Work that happens after the user has gone. The question throughout: **the worker acts with nobody present, so what proves that someone was allowed to ask?**

## Data flow diagram

```mermaid
flowchart LR
  P2(("P2 API<br/>publisher"))
  P1(("P1 Scheduler"))
  D1[("D1 Job queue")]
  D2[("D2 Tenant tables<br/>and files")]
  subgraph wrk ["General worker"]
    P3(("P3 Job<br/>runner"))
    P5(("P5 Webhook<br/>sender"))
    P6(("P6 Message<br/>sender"))
    P7(("P7 Reports and<br/>exports"))
  end
  subgraph ren ["Isolated network"]
    P4(("P4 PDF<br/>renderer"))
  end
  E1[/"E1 Customer's<br/>webhook endpoint"/]
  E2[/"E2 Tax, SMS and<br/>email vendors"/]
  P2 -- "job name, row ID" --> D1
  P1 -- "job name" --> D1
  D1 -- "job name, row ID" --> P3
  P3 -- "row and its state" --> D2
  P3 -- "delivery row" --> P5
  P3 -- "message row" --> P6
  P3 -- "report or export row" --> P7
  P3 -- "HTML" --> P4
  P4 -- "PDF" --> P3
  P5 -- "signed event" --> E1
  P6 -- "message, pay link" --> E2
  E2 -- "tax rate, area name" --> P3
  P7 -- "CSV" --> D2
```

Squares with slanted sides are outside parties, circles are processes, cylinders are stores. Boxes are trust boundaries. Replies follow the same path back and aren't drawn unless they carry something new.

### Trust boundaries

| Boundary | What changes there | What crosses it |
|---|---|---|
| **API to worker** | The user, their session and their permissions are left behind; only a row ID crosses | Jobs |
| Worker to renderer | Content written by customers meets a full browser | HTML in, PDF out |
| Worker to customer endpoints | Duebird connects to an address that a customer chose | Webhook deliveries |
| Vendor to worker | A reply from outside becomes part of an invoice | Tax rate, area name |

## Coverage

Each cell is a threat number, or a letter for the reason there isn't one. `·` means the category doesn't apply to that kind of element: outside parties can be impersonated or deny things (S, R), processes can suffer all six, and stores can't be impersonated or gain rights (T, R, I, D).

| Element | What only it holds or does | S | T | R | I | D | E |
|---|---|---|---|---|---|---|---|
| **P1** Scheduler | Decides that work starts at all | a | 02 | b | c | 01 | d |
| **P2** API publisher | Can add jobs, nothing else | e | f | g | h | i | j |
| **D1** Job queue | Orders the worker obeys | · | 03, 04 | 07 | 05 | 06 | · |
| **P3** Job runner | Acts for any organization with nobody watching | k | 11 | l | 08, 10, 11 | 09 | 08 |
| **P4** PDF renderer | Runs a browser on customers' content | m | 26 | n | 12 | 25 | 13 |
| **P5** Webhook sender | Connects to addresses customers choose | 18 | 19 | o | 17, 27 | p | 17 |
| **P6** Message sender | Speaks to strangers in Duebird's name; spends money | 14, 15 | q | r | 24 | 16 | s |
| **P7** Reports and exports | Runs queries that users saved earlier | t | 20 | u | 21 | 28 | 20 |
| **E1** Customer's webhook endpoint | Receives business events | 23 | · | v | · | · | · |
| **E2** Vendors | Their replies end up in our documents | 22 | · | w | · | · | · |

**Reasons:** **a** It takes no requests. Its queue account is covered by T-WRK-03. **b** Runs are logged with their time. **c** It holds job names only. **d** It can only add jobs (T-WRK-03). **e** Its queue password is unique (ADR-004). **f** What it writes is T-WRK-03. **g** See T-WRK-07. **h** It can add jobs but not read them. Checked in spike 2. **i** See T-WRK-06. **j** Spike 2: its account can run one command. **k** A false order is T-WRK-03. **l** See T-WRK-07. **m** Only the worker shares its network. **n** It decides nothing. **o** Every attempt is a row in `webhook_deliveries`. **p** See T-WRK-09. **q** What a message says is T-WRK-15 and T-WRK-26. **r** Every message is recorded. **s** It gives no access. **t** It has no identity of its own. **u** Exports are audited (T-TEN-02). **v** Each delivery and its status are recorded. **w** Requests and replies' status are recorded.

The job runner's tables and files (D2) are analysed in [tenant data](1-tenant-data.md). Refund and reconciliation jobs are in [money](2-money.md).

## Threats, per element

| ID | Element | STRIDE | Threat | Severity | Decision | Handled by |
|---|---|---|---|---|---|---|
| T-WRK-01 | P1 | D | The scheduler stops, and reminders, reports and reconciliation silently don't happen | Medium | Mitigate | SC-PAY-3.2, P7 operations |
| T-WRK-02 | P1 | T | Two schedulers run during a deployment, and every reminder is sent twice | Medium | Mitigate | SC-X.13 |
| T-WRK-03 | D1 | T | Someone who can write to the queue adds a job for an organization they don't belong to, and the worker obeys | High | Mitigate | SC-X.14 |
| T-WRK-04 | D1 | T | A message in Python's pickle format runs a command in the worker when it's read. **Proved in spike 2** | Critical | Mitigate | SC-X.10 |
| T-WRK-05 | D1 | I | Tokens or customer data in job arguments can be read by anyone who can see the queue | High | Mitigate | SC-ADM-3.2 |
| T-WRK-06 | D1 | D | The queue is flooded or wiped, and jobs are lost | Medium | Mitigate | ADR-004 |
| T-WRK-07 | D1 | R | A job runs, and nobody can tell which user caused it | Medium | Mitigate | SC-X.14 |
| T-WRK-08 | P3 | E, I | A flaw in one job type gives the attacker every secret the worker holds | High | Mitigate | SC-X.18, ADR-006 |
| T-WRK-09 | P3 | D | One customer's dead webhook endpoints keep every worker busy, and other customers' work waits | Medium | Mitigate | SC-X.18 |
| T-WRK-10 | P3 | I | Error text with customer data is stored with failed jobs. **Seen in spike 2** | Medium | Mitigate | SC-ADM-3.3, ADR-004 |
| T-WRK-11 | P3 | T, I | A job for organization A reads or writes organization B's rows | High | Mitigate | SC-X.3, SC-API-3.1 |
| T-WRK-12 | P4 | I | HTML in an invoice note makes the browser fetch an internal address and print the answer in the PDF. **Proved in spike 3** | High | Mitigate | SC-PDF-1.3, ADR-006 |
| T-WRK-13 | P4 | E | A crafted page exploits a flaw in Chromium and runs code in the container | High | Mitigate | ADR-006, P3 platform work |
| T-WRK-14 | P6 | S | A business adds strangers as "customers" and sends them reminders they can't stop | Low | Accept | RA-006 |
| T-WRK-15 | P6 | S | Someone names an organization after a well-known company and sends fake invoices to strangers. The emails really do come from Duebird | Medium | Mitigate | SC-INV-2.2 |
| T-WRK-16 | P6 | D | A script sends thousands of SMS messages at Duebird's cost | Medium | Mitigate | SC-REM-2.1, SC-REM-2.2 |
| T-WRK-17 | P5 | I, E | A customer registers an address that passes the check, then points it at an internal service | High | Mitigate | SC-X.11, SC-WHK-1.1 |
| T-WRK-18 | P5 | S | An attacker sends a customer's system a fake "invoice paid" event | High | Mitigate | SC-WHK-1.2 |
| T-WRK-19 | P5 | T | A delivery with a long retry delay is sent twice. **Proved in spike 2** | Medium | Mitigate | ADR-004, SC-X.13 |
| T-WRK-20 | P7 | T, E | A saved report holds a column name that is really SQL. It runs at night, long after the API accepted it | High | Mitigate | SC-RPT-1.1, SC-RPT-1.2 |
| T-WRK-21 | P7 | I | A customer's name starts with `=`, and becomes a formula when the CSV is opened in a spreadsheet | Medium | Mitigate | SC-RPT-1.3 |
| T-WRK-22 | E2 | S | A hacked tax vendor returns HTML as the area name, or a wrong rate | High | Mitigate | SC-PDF-1.1, SC-PDF-1.2 |
| T-WRK-23 | E1 | S | A customer's domain expires, someone else buys it, and receives the customer's events | Low | Mitigate | SC-X.18 |
| T-WRK-24 | P6 | I | A breach at the SMS or email vendor exposes pay links | Medium | Mitigate | SC-PAY-1.2, ADR-004 |
| T-WRK-25 | P4 | D | A page that never finishes loading blocks all PDFs | Low | Mitigate | ADR-006 |
| T-WRK-26 | P4 | T | A customer's note adds HTML that changes the amount or bank details shown on the invoice | High | Mitigate | SC-PDF-1.1 |
| T-WRK-27 | P5 | I | A webhook's response is shown to the customer, so they can read what an internal service answered | High | Mitigate | SC-WHK-1.3 |
| T-WRK-28 | P7 | D | One organization saves reports so large that the nightly run never ends | Medium | Mitigate | SC-X.18, ADR-004 |

## Threats, per interaction

A second pass over flows that cross a trust boundary, looking for threats that exist only between two parts.

| ID | Flow | STRIDE | Threat | Severity | Decision | Handled by |
|---|---|---|---|---|---|---|
| T-WRK-29 | API → queue → job runner | E | A user is allowed to start an export, is removed from the organization, and the job still delivers it | Medium | Mitigate | SC-X.14, SC-API-3.1 |
| T-WRK-30 | Job runner → customer endpoint | D | The endpoint answers one byte at a time and holds the connection open | Medium | Mitigate | SC-X.11 |
| T-WRK-31 | Tax vendor → job runner → renderer | T | The vendor's text passes two trusted components before it reaches the browser, and each assumes the other cleaned it | High | Mitigate | SC-PDF-1.1, SC-PDF-1.2 |
