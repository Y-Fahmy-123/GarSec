"""Carries out a refund that the API authorized and recorded (RFD-1).

The provider is asked outside any transaction, so its answer can get lost after the
money moved. Three things keep that from paying twice (SC-X.13):

- The refund's own ID is the idempotency key, so asking again finds the same refund.
  Not the payment's ID: two refunds of one payment would then count as one.
- The attempt is counted before the provider is asked. Every later attempt first
  asks what became of the earlier one.
- A refund only counts as failed when the provider says so. Without an answer it stays
  pending, and keeps its part of the payment reserved, for as long as it takes."""
from .http.safe_client import OutboundError
from .log import log
from .provider import UnreadableAnswer

ALERT_AFTER = 3  # attempts without an answer


def perform_refund(database, provider, refund_id):
    organization_id = database.organization_of_refund(refund_id)
    if organization_id is None:
        log("refund.ignored", refundId=refund_id, reason="missing")
        return
    with database.organization(organization_id) as refunds:
        refund = refunds.start(refund_id)
    if refund is None:
        log("refund.ignored", refundId=refund_id, reason="settled")
        return
    attempt = refund["attempts"] + 1
    try:
        answer = provider.find_refund(refund_id, refund) if attempt > 1 else None
        if answer is None:
            answer = provider.refund(refund_id, refund)
    except (OutboundError, UnreadableAnswer) as error:
        reason = getattr(error, "code", "unreadable")
        log("refund.unconfirmed", alert=attempt >= ALERT_AFTER or reason == "unreadable", refundId=refund_id, attempt=attempt, reason=reason)
        return
    if answer["status"] == "pending":
        log("refund.pending", refundId=refund_id, attempt=attempt)
        return
    with database.organization(organization_id) as refunds:
        settled = refunds.settle(refund_id, answer["status"], answer["id"])
    if not settled:
        log("refund.ignored", refundId=refund_id, reason="settled")
    elif answer["status"] == "succeeded":
        log("refund.succeeded", refundId=refund_id, attempt=attempt)
    else:
        log("refund.failed", alert=True, refundId=refund_id, attempt=attempt)
