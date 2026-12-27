"""Tells an organization's own systems what happened to its invoices (WHK-1). The database
records each event with the change itself (migration 008), once for each endpoint.

The address is a customer's choice, so every attempt is a new connection through the safe
client, which looks the name up and checks where it leads at that moment (SC-WHK-1.1).
Only the status code of the answer is looked at; its body isn't even read (SC-WHK-1.3).

An event can arrive twice, for instance if its answer got lost. It then has the same ID."""
import base64
import hashlib
import hmac
import json
import time

from .http.safe_client import OutboundError, public_client
from .log import log

MAX_ATTEMPTS = 8  # ADR-004
PAUSE_AFTER = 20  # failures in a row (SC-X.18)
TOTAL_SECONDS = 5  # below the client's usual 10: one slow endpoint holds up everyone's work


def signing_secret(key, salt):
    """The same as in the API's src/webhooks/signing.js, which shows it to the owner once."""
    made = hmac.new(key.encode(), b"duebird webhook v1\0" + salt, hashlib.sha256).digest()
    return "whsec_" + base64.urlsafe_b64encode(made).rstrip(b"=").decode()


def signature(secret, timestamp, body):
    return hmac.new(secret.encode(), f"{timestamp}.".encode() + body, hashlib.sha256).hexdigest()


def body_of(delivery):
    """The same bytes on every attempt."""
    return json.dumps({"id": str(delivery["public_id"]), "type": delivery["event_type"], "createdAt": delivery["created_at"].isoformat(),
                       "data": delivery["data"]}, sort_keys=True, separators=(",", ":")).encode()


def post(url, headers, body, client=public_client):
    """The status code, and nothing else."""
    return client(url, total_seconds=TOTAL_SECONDS).status_of("POST", url, headers, body)


def wait_minutes(attempt):
    """1, 4, 16 and so on, up to a day: about two days in all."""
    return min(4 ** (attempt - 1), 24 * 60)


def deliver_webhook(database, signing_key, delivery_id, send=post, now=time.time):
    organization_id = database.organization_of_delivery(delivery_id)
    if organization_id is None:
        log("webhook.ignored", deliveryId=delivery_id, reason="missing")
        return
    with database.webhooks(organization_id) as webhooks:
        delivery = webhooks.start(delivery_id, MAX_ATTEMPTS)
    if delivery is None:
        log("webhook.ignored", deliveryId=delivery_id, reason="not_waiting")
        return
    body, timestamp = body_of(delivery), int(now())
    signed = signature(signing_secret(signing_key, delivery["secret_salt"]), timestamp, body)
    try:
        status = send(delivery["url"], {
            "Content-Type": "application/json", "User-Agent": "Duebird-Webhooks/1",
            "Duebird-Signature": f"t={timestamp},v1={signed}"}, body)
        error = None if 200 <= status < 300 else f"answered_{status}"
    except OutboundError as problem:
        error = problem.code
    with database.webhooks(organization_id) as webhooks:
        paused = webhooks.finish(delivery, error, MAX_ATTEMPTS, PAUSE_AFTER, wait_minutes(delivery["attempt"]))
    about = {"deliveryId": delivery_id, "attempt": delivery["attempt"]}
    if error is None:
        log("webhook.delivered", **about)
    else:
        log("webhook.failed", **about, reason=error)
    if paused:
        log("webhook.endpoint_paused", alert=True, endpointId=delivery["endpoint"], failures=PAUSE_AFTER)
