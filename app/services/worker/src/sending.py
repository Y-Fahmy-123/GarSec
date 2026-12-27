"""Sends an invoice that the API authorized (INV-2).

An email can't be part of a database transaction, so the row says how far it got:

    queued -> sending -> sent
      ^          |
      +----------+--> failed      the mail server refused it, for sure

The row says "sending" before the email leaves. A second copy of the job sees that
and stops, so nobody gets two emails (SC-X.13). If the worker dies in between,
nobody knows whether the email went out: it's then treated as sent, marked
uncertain, and a person can send it again.

A draft gets its tax first. Without a usable answer from the tax provider it stays a
draft: nobody is sent a guessed amount (vendor-reviews.md)."""
import secrets
from hashlib import sha256

from .log import log
from .mail import MaybeDelivered, NotDelivered, one_line
from .tax import TaxUnavailable

MAX_ATTEMPTS = 3


def new_token():
    """256 random bits, 43 characters, like the API's (SC-X.12)."""
    return secrets.token_urlsafe(32)


def hash_token(token):
    return sha256(token.encode()).digest()


def amount_in_words(invoice):
    # Every invoice is in USD so far, so minor units are always hundredths.
    return f"{invoice['currency']} {invoice['due'] // 100:,}.{invoice['due'] % 100:02d}"


def compose(organization, invoice, pay_url, pay_token, report_token):
    name = one_line(organization)
    # After the #, a token stays in the browser and out of every log (SC-X.16).
    return f"Invoice {invoice['number']} from {name}, sent through Duebird", [
        f"\"{name}\" sent you an invoice through Duebird.",
        f"Invoice: {invoice['number']}\nAmount due: {amount_in_words(invoice)}\nDue date: {invoice['due_date'].isoformat()}",
        f"See the invoice and pay it online:\n{pay_url}/pay#token={pay_token}",
        "Businesses use Duebird to send invoices. We don't check who they are. If you don't know this one or didn't expect "
        f"an invoice, don't pay, and tell us here:\n{pay_url}/report#token={report_token}",
    ]


def _fail(sends, send, attempts, error, permanent=False):
    if permanent or attempts >= MAX_ATTEMPTS:
        sends.give_up(send, error)
    else:
        sends.try_later(send, minutes=2 ** attempts)


def _find_tax(database, tax_provider, organization_id, send_id):
    """The tax for a draft that is about to go out, asked outside any transaction.
    None if this send isn't for a draft, or isn't waiting any more."""
    with database.organization(organization_id) as sends:
        invoice, send = sends.lock(send_id)
    if send["status"] != "queued" or send["recipient"] is None or invoice["status"] != "draft":
        return None
    return tax_provider.tax_on(invoice["subtotal"], invoice["currency"])


def send_invoice(database, mailer, pay_url, tax_provider, send_id):
    organization_id = database.organization_of_send(send_id)
    if organization_id is None:
        log("invoice.send_ignored", sendId=send_id, reason="missing")
        return
    try:
        tax = _find_tax(database, tax_provider, organization_id, send_id)
    except TaxUnavailable as problem:
        with database.organization(organization_id) as sends:
            _, send = sends.lock(send_id)
            if send["status"] == "queued":
                sends.count_attempt(send)
                _fail(sends, send, send["attempts"] + 1, "tax_unavailable")
        log("invoice.held_for_tax", alert=True, sendId=send_id, attempt=send["attempts"] + 1, reason=problem.reason)
        return
    pay_token, report_token = new_token(), new_token()
    with database.organization(organization_id) as sends:
        invoice, send = sends.lock(send_id)
        if send["status"] == "sending" and send["is_stale"]:
            sends.issue(send, invoice, uncertain=True)
            log("invoice.send_uncertain", alert=True, sendId=send_id)
            return
        if send["status"] != "queued":
            log("invoice.send_ignored", sendId=send_id, reason=send["status"])
            return
        if send["recipient"] is None or invoice["status"] not in ("draft", "sent", "partially_paid"):
            sends.cancel(send)
            log("invoice.send_cancelled", sendId=send_id, invoiceStatus=invoice["status"])
            return
        if invoice["status"] == "draft" and tax is None:
            return  # another copy of this job had it a moment ago; the sweep comes back
        if invoice["status"] == "draft":
            # The invoice can't change while it's being sent, so this is the tax on
            # the amount that is there now.
            sends.apply_tax(invoice, tax)
            invoice, _ = sends.lock(send_id)
        sends.claim(send, invoice, hash_token(pay_token), hash_token(report_token))
        subject, lines = compose(sends.organization_name(), invoice, pay_url, pay_token, report_token)

    uncertain = failure = None
    try:
        mailer.send(send["recipient"], subject, lines)
    except MaybeDelivered:
        uncertain = True
    except NotDelivered as error:
        failure = error

    with database.organization(organization_id) as sends:
        invoice, send = sends.lock(send_id)
        if send["status"] != "sending":
            return  # this took so long that the row was settled without us
        if failure is None:
            sends.issue(send, invoice, uncertain=bool(uncertain))
        else:
            _fail(sends, send, send["attempts"], "email_refused", failure.permanent)
    if failure is None:
        log("invoice.send_uncertain" if uncertain else "invoice.sent", sendId=send_id, **({"alert": True} if uncertain else {}))
    else:
        log("invoice.send_failed", sendId=send_id, attempt=send["attempts"], permanent=failure.permanent)
