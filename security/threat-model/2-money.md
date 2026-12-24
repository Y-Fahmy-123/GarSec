# 2. Money

> **Model answer.** Doing the exercises? Draw and fill in your own first: [STRIDE guide](../../learn/p2/task-5-stride.md).

Paying, refunding, crediting and reconciling. The question throughout: **can money or its records change without a real, authorized reason?**

## Data flow diagram

```mermaid
flowchart LR
  E1[/"E1 Payer"/]
  E2[/"E2 Payment<br/>provider"/]
  E3[/"E3 Accountant"/]
  subgraph api ["API"]
    P1(("P1 Pay page<br/>and checkout"))
    P2(("P2 Payment event<br/>handler"))
    P3(("P3 Refunds, credit<br/>and referrals"))
  end
  subgraph wrk ["Money worker"]
    P4(("P4 Refund<br/>job"))
    P5(("P5 Reconciliation"))
  end
  D1[("D1 Money records")]
  D2[("D2 Money queue")]
  E1 -- "pay token" --> P1
  P1 -- "amount, currency, invoice ID" --> E2
  E1 -- "card details, never through Duebird" --> E2
  E2 -- "signed payment event" --> P2
  P1 -- "read invoice" --> D1
  P2 -- "payment recorded" --> D1
  E3 -- "refund or credit note, fresh MFA" --> P3
  P3 -- "approved refund" --> D1
  P3 -- "refund ID" --> D2
  D2 -- "refund ID" --> P4
  P4 -- "payment ID, amount, idempotency key" --> E2
  P4 -- "result" --> D1
  P5 -- "list payments and refunds" --> E2
  D1 -- "all payments and refunds" --> P5
```

Squares with slanted sides are outside parties, circles are processes, cylinders are stores. Boxes are trust boundaries. Replies follow the same path back and aren't drawn unless they carry something new.

### Trust boundaries

| Boundary | What changes there | What crosses it |
|---|---|---|
| Internet to API | The payer has no account, only a link | Pay token |
| **Payment provider to API** | The most valuable message in the system arrives from outside | Signed payment events |
| API to money worker | A decision made for a user becomes an action with no user present | Refund ID |
| Money worker to provider | Duebird asks for real money to move | Refund requests |

## Coverage

Each cell is a threat number, or a letter for the reason there isn't one. `·` means the category doesn't apply to that kind of element: outside parties can be impersonated or deny things (S, R), processes can suffer all six, and stores can't be impersonated or gain rights (T, R, I, D).

| Element | What only it holds or does | S | T | R | I | D | E |
|---|---|---|---|---|---|---|---|
| **E1** Payer | Only a link | 01 | · | 02 | · | · | · |
| **E2** Payment provider | The word that decides whether an invoice is paid | 03 | · | 04 | · | · | · |
| **E3** Accountant | Permission to send money back | 14 | · | 13 | · | · | · |
| **P1** Pay page and checkout | Decides how much is charged | a | 05, 06 | b | 07 | c | d |
| **P2** Payment event handler | The only code that may mark an invoice paid | e | 08 | f | g | 21 | h |
| **P3** Refunds, credit and referrals | Decides how much is given back | 11, 29 | 09, 10, 26, 27, 28 | 28 | i | j | 10, 12, 29 |
| **P4** Refund job | Holds the payment provider's key | 15 | 15, 16 | k | 17 | l | 17 |
| **P5** Reconciliation | The only check on everything else; reads across all organizations | m | n | o | 19 | 18 | p |
| **D1** Money records | What was paid, refunded and credited | · | 20 | q | r | s | · |
| **D2** Money queue | Refunds about to happen | · | t | u | v | w | · |

**Reasons:** **a** Lookalike pages are T-WRK-15. **b** Viewing has no consequence to deny. Paying is recorded by the provider. **c** Covered by the public rate limit; the provider's page carries the load. **d** There's no account to gain rights in. Reaching more than one invoice is T-MON-07. **e** A forged sender is T-MON-03. **f** See T-MON-02. **g** It returns only an acknowledgement. **h** It has one action. Doing it wrongly is T-MON-08 and T-MON-20. **i** It returns the caller's own refund. **j** Blocking refunds harms nobody for long; they can be retried. **k** The refund row records who asked (T-MON-13). **l** Slow jobs blocking refunds is T-WRK-09. **m** It accepts no input from people or services. **n** Its database role can only read. **o** Its result is an alert and a stored report. **p** See T-MON-19. **q** See T-TEN-26. **r** See T-TEN-16 and T-TEN-27. **s** See T-TEN-28. **t** See T-MON-15. **u** See T-WRK-07. **v** It holds refund IDs only. **w** See T-WRK-06.

## Threats, per element

| ID | Element | STRIDE | Threat | Severity | Decision | Handled by |
|---|---|---|---|---|---|---|
| T-MON-01 | E1 | S | Someone who was forwarded the invoice email opens the link and sees the payer's name and what they owe | Low | Mitigate | SC-PAY-1.2 |
| T-MON-02 | E1 | R | A payer claims they paid, or a business claims it wasn't paid, and nobody can show what the provider said | Medium | Mitigate | SC-PAY-2.3 |
| T-MON-03 | E2 | S | An attacker sends a forged "payment succeeded" event, and an unpaid invoice is marked paid | Critical | Mitigate | SC-PAY-2.1 |
| T-MON-04 | E2 | R | The provider's records and ours disagree, and nobody notices | High | Mitigate | SC-PAY-3.1 |
| T-MON-05 | P1 | T | A payer changes the amount in the checkout request and settles 1,000 with 1 | High | Mitigate | SC-PAY-1.1 |
| T-MON-06 | P1 | T | A payer pays twice in two tabs, or pays an invoice while it's being voided | Medium | Mitigate | SC-PAY-1.3 |
| T-MON-07 | P1 | I | An attacker guesses or reuses pay tokens to read other invoices | High | Mitigate | SC-INV-2.1, SC-PAY-1.2 |
| T-MON-08 | P2 | T | A real event is replayed, or one for a small amount is matched to a large invoice | High | Mitigate | SC-PAY-2.2 |
| T-MON-09 | P3 | T | An accountant issues a credit note for a paid invoice **and** refunds the payment. Each limit passes, and the money goes back twice | High | Accept | RA-004, SC-CRN-1.3 |
| T-MON-10 | P3 | T, E | Many small refunds sent at the same moment each pass the "not more than paid" check, and together exceed it | High | Mitigate | SC-RFD-1.1 |
| T-MON-11 | P3 | S | A script signs up fake businesses that send one invoice each, and collects referral credit | Medium | Accept | RA-005 |
| T-MON-12 | P3 | E | An accountant refunds a payment that belongs to another organization | High | Mitigate | SC-RFD-1.2 |
| T-MON-13 | E3 | R | An accountant refunds a friend, then blames a colleague | High | Mitigate | SC-X.8, SC-ORG-5.1 |
| T-MON-14 | E3 | S | An attacker takes over an accountant's session and refunds everything | High | Mitigate | SC-RFD-1.3 |
| T-MON-15 | P4 | T, S | Someone who can write to the queue adds a refund job nobody approved | High | Mitigate | SC-X.14 |
| T-MON-16 | P4 | T | The worker crashes after the provider paid, and the retry pays again | High | Mitigate | SC-X.13 |
| T-MON-17 | P4 | I, E | Any flaw in any background job exposes the payment key, because all jobs share one process | High | Mitigate | SC-X.18 |
| T-MON-18 | P5 | D | Reconciliation stops running. Nothing alerts, because silence looks the same as "no differences" | Medium | Mitigate | SC-PAY-3.2 |
| T-MON-19 | P5 | I | The reconciliation role reads every organization's payments; stolen, it exposes them all | High | Mitigate | ADR-002, SC-X.18 |
| T-MON-20 | D1 | T | A code path other than the payment event handler sets an invoice to paid | High | Mitigate | ADR-001, SC-INV-1.2 |
| T-MON-21 | P2 | D | A flood of forged events delays the real ones, and paid invoices stay "unpaid" | Medium | Mitigate | SC-PAY-2.1, SC-PAY-3.1 |
| T-MON-26 | P3 | T | Negative, huge or fractional amounts overflow and produce a wrong total | High | Mitigate | SC-INV-1.1 |
| T-MON-27 | P3 | T | A credit note is larger than its invoice, or a repeated request issues it twice, and creates spendable credit | High | Mitigate | SC-CRN-1.1, SC-CRN-1.2 |
| T-MON-28 | P3 | T, R | An accountant voids a paid invoice to hide income | High | Mitigate | SC-INV-5.1 |
| T-MON-29 | P3 | S, E | A leaked integration key with the refund scope sends refunds, and no MFA check applies to it | High | Mitigate | SC-RFD-1.4, SC-API-1.1 |

## Threats, per interaction

A second pass over flows that cross a trust boundary, looking for threats that exist only between two parts.

| ID | Flow | STRIDE | Threat | Severity | Decision | Handled by |
|---|---|---|---|---|---|---|
| T-MON-22 | Provider → payment event handler | T | The signature is checked over one form of the body, but the amount is read from another | High | Mitigate | SC-PAY-2.1 |
| T-MON-23 | Provider → payer's browser → pay page | S | The payer opens the "success" address by hand, and the page tells the business the invoice is paid | Medium | Mitigate | ADR-001 |
| T-MON-24 | Refund handler → queue → refund job | T | A refund is stopped by the daily limit or by staff after it was queued, and the job pays it anyway | High | Mitigate | SC-X.14 |
| T-MON-25 | Refund job → provider | R | The provider's reply is lost, so Duebird can't tell whether money moved | Medium | Mitigate | ADR-004, SC-X.13 |
