"""Compares Duebird's payments with the provider's, once a day (PAY-3). It reports
and changes nothing: a difference is for a person to explain."""
from datetime import datetime, timedelta, timezone

from .log import log

# Newer payments may still be on their way here. The next day looks at them again.
GRACE = timedelta(minutes=15)
REFUNDED = ("refunded", "partially_refunded")


def compare(ours, theirs, cutoff):
    findings = []

    def report(kind, payment=None, other=None, mine=None, their=None):
        findings.append({
            "kind": kind, "payment_id": payment and payment["public_id"],
            "provider_payment_id": other["id"] if other else payment["provider_payment_id"],
            "ours": mine, "theirs": their})

    known = set()
    for payment in ours:
        known.add(payment["provider_payment_id"])
        other = theirs.get(payment["provider_payment_id"])
        amounts = f"{payment['amount']} {payment['currency']}"
        if other is None:
            if payment["created_at"] < cutoff:
                report("only_ours", payment, mine=amounts)
            continue
        if (payment["amount"], payment["currency"]) != (other["amount"], other["currency"]):
            report("amount_differs", payment, other, amounts, f"{other['amount']} {other['currency']}")
        status = "succeeded" if payment["status"] in REFUNDED else payment["status"]
        if status != other["status"] and payment["created_at"] < cutoff:
            report("status_differs", payment, other, payment["status"], other["status"])
        # One that is on its way may already have arrived there.
        low, high = payment["refunded"], payment["refunded"] + payment["refunding"]
        if not low <= other["refunded"] <= high or (payment["status"] in REFUNDED) != (low > 0):
            report("refund_differs", payment, other, f"{low} {payment['status']}", str(other["refunded"]))
    for other in theirs.values():
        if other["id"] not in known and other["created_at"] < cutoff:
            report("only_theirs", other=other, their=f"{other['amount']} {other['currency']}")
    return findings


def reconcile(database, provider, now=lambda: datetime.now(timezone.utc)):
    with database.run_of_today() as run:
        if run is None:
            log("reconciliation.skipped")
            return
        cutoff = now() - GRACE
        # Theirs first: what arrives here in between is inside the grace time.
        theirs = provider.payments()
        ours = run.payments()
        findings = compare(ours, theirs, cutoff)
        # Before the commit: if that fails, the alerts are repeated, not lost.
        for finding in findings:
            log("reconciliation.difference", alert=True, kind=finding["kind"], paymentId=finding["payment_id"],
                providerPaymentId=finding["provider_payment_id"], ours=finding["ours"], theirs=finding["theirs"])
        run.finish(len(ours), findings)
    log("reconciliation.finished", compared=len(ours), differences=len(findings))
