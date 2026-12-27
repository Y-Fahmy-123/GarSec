# Duebird — Third-Party Vendor Reviews

> **Model answer.** Learning with GarSec? [Try it yourself](../../learn/p1/task-5-vendors-and-privacy.md) first.

| | |
|---|---|
| Version | 1.0 |
| Owner | Youssef Fahmy — tech lead and AppSec engineer |
| Status | Approved at P1 requirements review (2026-12-15) |
| Last updated | 2026-12-15 |

Every vendor is two risks at once: Duebird's data leaving to them, and their responses coming back into Duebird. The second one is usually forgotten. A vendor's API is input from outside, no matter how reputable the vendor is, because vendors get breached too.

In the training environment each vendor is a mock service in `thirdparty/`, which can also be switched to a "compromised" mode for testing.

## Summary

| Vendor | What Duebird sends | What Duebird trusts in replies | Worst case if the vendor is compromised |
|---|---|---|---|
| Payment provider | Invoice ID, amount, currency, return URLs | Payment status, amount, IDs, only from signed events or API reads | Forged payment results; mitigated by signatures and daily reconciliation |
| Tax provider | Seller and buyer country and postal code, line item category, amounts | Tax rate and jurisdiction name, validated and escaped | Malicious content in invoice PDFs; wrong tax |
| SMS provider | Recipient phone number, reminder text with amount and pay link | Delivery status only | Pay links exposed to the attacker; spam sent in Duebird's name |
| Email (SMTP relay) | Recipient email, invoice and sign-in emails with links | Nothing | Pay links and magic links exposed |

## Payment provider

- **Data sent:** invoice ID as metadata, amount, currency, success and cancel URLs. No payer personal data beyond what the payer types on the provider's page.
- **Trusted from replies:** only events with a valid signature (ADR-001) and results of API calls Duebird makes itself. Amounts and currencies are compared with what Duebird requested.
- **Credentials:** API key and webhook secret in the secrets store; separate per environment.
- **Failure behaviour:** if the provider is down, checkout shows an error; nothing is marked paid. Refund requests are queued and retried.

## Tax provider

- **Data sent:** seller country and postal code, buyer country and postal code, product category, and amounts. No names, emails, or tax IDs.
- **Trusted from replies:** nothing directly. The response is validated against a fixed schema: tax rate as a decimal between 0 and 50%, jurisdiction code from an allowlist, jurisdiction name as plain text up to 100 characters. Unknown fields are dropped.
- **Not sent yet:** country and postal code. Duebird has no field for either, for a seller or a buyer, so it sends `null` and never guesses. A real provider can't work with that: collecting them comes before connecting one.
- **Requirements created:**
    - Calls go through the safe HTTP client with a 3-second timeout and no redirects (SC-X.11).
    - Every response field placed in the invoice template is HTML-escaped (SC-PDF-1.1).
    - If the provider fails or returns invalid data, the invoice is held in draft with a clear error; it is never sent with a guessed tax amount.

## SMS provider

- **Data sent:** the customer's phone number and the reminder text, which includes the amount due and the pay link.
- **Trusted from replies:** delivery status only: whether the provider took our own message, and later whether it ever got it. An answer that breaks the schema counts as no answer.
- **Requirements created:** the per-organization daily SMS limit (see `sensitive-flows.md`); pay links in SMS expire when the invoice is paid or voided. Each message has a link of its own.
- **Needed from a real provider:** it honours an idempotency key, and can say whether it got a message. Without that, a lost answer means sending twice or not at all.

## Email (SMTP relay)

- **Data sent:** recipients and message bodies, including pay links, invites, and magic links.
- **Requirements created:** magic links and invites expire quickly and are single use, so a leaked mailbox history is worth little; SPF, DKIM, and DMARC are configured for the sending domain before any real deployment.

## Review triggers

Re-review a vendor when the data sent to it changes, when a new response field is used, or when the vendor reports a security incident.
