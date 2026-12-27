"""Reminders of unpaid invoices (REM-1, REM-2). A person asks for one through the API, or
the schedule makes one due. Either way it's a row for each message, and this sends what
the row says, if the invoice is still owed (SC-X.14).

A message goes through the same states as an invoice email in sending.py, and says
"sending" before it leaves. If the worker dies or the answer is lost, then for an email
nobody knows whether it went out, and it counts as sent. The SMS provider can be asked,
so a text message is sent again only if the provider never got it (SC-X.13)."""
from .http.safe_client import OutboundError
from .log import log
from .mail import MaybeDelivered, NotDelivered, one_line
from .sending import amount_in_words, hash_token, new_token

MAX_ATTEMPTS = 3
SMS_ALERT = 160  # 80% of the 200 that an organization can send in 24 hours (sensitive-flows.md)
MAX_NAME_IN_SMS = 30  # a text message is paid for by its length


def compose_email(organization, invoice, pay_url, pay_token, report_token):
    name = one_line(organization)
    return f"Reminder: invoice {invoice['number']} from {name}, sent through Duebird", [
        f"This is a reminder from \"{name}\" about an invoice that isn't paid yet.",
        f"Invoice: {invoice['number']}\nAmount due: {amount_in_words(invoice)}\nDue date: {invoice['due_date'].isoformat()}",
        f"See the invoice and pay it online:\n{pay_url}/pay#token={pay_token}",
        "Businesses use Duebird to send invoices. We don't check who they are. If you don't know this one or didn't expect "
        f"an invoice, don't pay, and tell us here:\n{pay_url}/report#token={report_token}",
    ]


def compose_sms(organization, invoice, pay_url, pay_token):
    name = one_line(organization)[:MAX_NAME_IN_SMS].strip()
    return (f"Reminder from {name} through Duebird: invoice {invoice['number']}, {amount_in_words(invoice)}, due {invoice['due_date'].isoformat()}. "
            f"Pay: {pay_url}/pay#token={pay_token}")


def plan_reminders(database):
    """Records what the organizations' schedules make due, and returns the messages to
    send. Safe to run twice at once: the database makes one reminder for each step."""
    planned = []
    for organization_id, invoice_id in database.find_due_reminders(500):
        with database.reminders(organization_id) as reminders:
            messages = reminders.plan(invoice_id)
        for message in messages:
            if message["message_status"] == "queued":
                planned.append(str(message["message_id"]))
                if message["sms_today"] == SMS_ALERT:
                    log("reminder.sms_budget", alert=True, messageId=message["message_id"], count=SMS_ALERT)
            else:
                log("reminder.sms_limit", alert=True, messageId=message["message_id"], count=message["sms_today"])
    log("reminder.planned", count=len(planned))
    return planned


def _look_for(database, sms, organization_id, message_id):
    """A text message whose sending was cut off a while ago: did the provider get it?"""
    try:
        arrived = sms.has(message_id)
    except OutboundError as error:
        with database.reminders(organization_id) as reminders:
            message, _ = reminders.lock(message_id)
            if message["status"] == "sending" and message["is_lost"]:
                reminders.finish(message, "sent", uncertain=True)
        log("reminder.unconfirmed", alert=True, messageId=message_id, reason=error.code)
        return
    with database.reminders(organization_id) as reminders:
        message, _ = reminders.lock(message_id)
        if message["status"] != "sending" or not message["is_stale"]:
            return  # another copy of this job was first
        if arrived:
            reminders.finish(message, "sent")
        elif message["attempts"] >= MAX_ATTEMPTS:
            reminders.finish(message, "failed", error="refused")
        else:
            reminders.try_later(message, minutes=0)  # the next sweep
    log("reminder.found" if arrived else "reminder.never_arrived", messageId=message_id)


def send_reminder(database, mailer, sms, pay_url, message_id):
    organization_id = database.organization_of_reminder(message_id)
    if organization_id is None:
        log("reminder.ignored", messageId=message_id, reason="missing")
        return
    pay_token, report_token = new_token(), new_token()
    with database.reminders(organization_id) as reminders:
        message, invoice = reminders.lock(message_id)
        by_sms = message["channel"] == "sms"
        cut_off = message["status"] == "sending" and message["is_stale"]
        if cut_off and not by_sms:
            reminders.finish(message, "sent", uncertain=True)
            log("reminder.uncertain", alert=True, messageId=message_id)
            return
        if message["status"] != "queued" and not cut_off:
            log("reminder.ignored", messageId=message_id, reason=message["status"])
            return
        if not cut_off:
            # It may have been paid, voided or credited since, or the customer deleted.
            if message["recipient"] is None or invoice["status"] not in ("sent", "partially_paid") or invoice["due"] <= 0:
                reminders.finish(message, "cancelled")
                log("reminder.cancelled", messageId=message_id, invoiceStatus=invoice["status"])
                return
            reminders.claim(message, invoice, hash_token(pay_token), None if by_sms else hash_token(report_token))
            name = reminders.organization_name()
    if cut_off:
        _look_for(database, sms, organization_id, message_id)
        return

    failure = None
    uncertain = False
    try:
        if by_sms:
            sms.send(message_id, message["recipient"], compose_sms(name, invoice, pay_url, pay_token))
        else:
            mailer.send(message["recipient"], *compose_email(name, invoice, pay_url, pay_token, report_token))
    except MaybeDelivered:
        if by_sms:
            log("reminder.unconfirmed", messageId=message_id, reason="no_answer")
            return  # it stays "sending", and a sweep looks for it in 10 minutes
        uncertain = True
    except NotDelivered as error:
        failure = error

    with database.reminders(organization_id) as reminders:
        message, _ = reminders.lock(message_id)
        if message["status"] != "sending":
            return  # this took so long that the row was settled without us
        if failure is None:
            reminders.finish(message, "sent", uncertain=uncertain)
        elif failure.permanent or message["attempts"] >= MAX_ATTEMPTS:
            reminders.finish(message, "failed", error="refused")
        else:
            reminders.try_later(message, minutes=2 ** message["attempts"])
    if failure is None:
        log("reminder.uncertain" if uncertain else "reminder.sent", messageId=message_id, channel=message["channel"], **({"alert": True} if uncertain else {}))
    else:
        log("reminder.failed", messageId=message_id, channel=message["channel"], attempt=message["attempts"], permanent=failure.permanent)
