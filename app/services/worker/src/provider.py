"""The payment provider's records and refunds, with the key that only worker-money has."""
import json
import re
from datetime import datetime
from urllib.parse import quote

from .http.safe_client import OutboundError

ID = re.compile(r"[A-Za-z0-9_-]{1,100}")
MAX_PAGES = 1000


class UnreadableAnswer(Exception):
    pass


def _amount(value):
    if type(value) is not int or not 0 <= value <= 100_000_000_000:
        raise ValueError
    return value


def _payment(item):
    """A vendor's answer is input like any other (vendor-reviews.md)."""
    if not ID.fullmatch(item["id"]) or item["status"] not in ("succeeded", "failed") or not re.fullmatch("[A-Z]{3}", item["currency"]):
        raise ValueError
    created_at = datetime.fromisoformat(item["createdAt"])
    if created_at.tzinfo is None:
        raise ValueError
    return {"id": item["id"], "status": item["status"], "currency": item["currency"], "amount": _amount(item["amount"]),
            "refunded": _amount(item["amountRefunded"]), "created_at": created_at}


def _refund(item, refund_id, refund):
    """It must be about exactly this refund, or it settles nothing."""
    expected = {"reference": refund_id, "paymentId": refund["provider_payment_id"], "amount": refund["amount"], "currency": refund["currency"]}
    if {name: item[name] for name in expected} != expected or type(item["amount"]) is not int:
        raise ValueError
    if not ID.fullmatch(item["id"]) or item["status"] not in ("pending", "succeeded", "failed"):
        raise ValueError
    return {"id": item["id"], "status": item["status"]}


class Provider:
    def __init__(self, url, key, client):
        self._url, self._key, self._client = url, key, client

    def payments(self):
        """All of them, by ID. Anything unreadable stops the comparison: a partial
        list would look like missing payments, or hide them."""
        found, after = {}, None
        try:
            for _ in range(MAX_PAGES):
                query = f"?after={quote(after, safe='')}" if after else ""
                answer = self._client.get_json(f"{self._url}/v1/payments{query}", {"Authorization": f"Bearer {self._key}"})
                page = [_payment(item) for item in answer["payments"]]
                found.update((payment["id"], payment) for payment in page)
                if answer["hasMore"] is False:
                    return found
                if not page or page[-1]["id"] == after:
                    break
                after = page[-1]["id"]
        except (KeyError, TypeError, ValueError):
            pass
        raise UnreadableAnswer

    def refund(self, refund_id, refund):
        """Asks for it. The same ID again gets the same refund, not a second one. A 422
        is the provider's own "no"; any other trouble leaves the outcome unknown."""
        body = {"reference": refund_id, "paymentId": refund["provider_payment_id"], "amount": refund["amount"], "currency": refund["currency"]}
        status, answer = self._client.request(
            "POST", f"{self._url}/v1/refunds",
            {"Authorization": f"Bearer {self._key}", "Content-Type": "application/json", "Idempotency-Key": refund_id}, json.dumps(body).encode())
        if status == 422:
            return {"id": None, "status": "failed"}
        if status != 200:
            raise OutboundError(f"answered_{status}")
        try:
            return _refund(json.loads(answer), refund_id, refund)
        except (KeyError, TypeError, ValueError, RecursionError):
            raise UnreadableAnswer from None

    def find_refund(self, refund_id, refund):
        """What became of it, or None if the provider never got the request."""
        answer = self._client.get_json(f"{self._url}/v1/refunds?reference={quote(refund_id, safe='')}", {"Authorization": f"Bearer {self._key}"})
        try:
            found = answer["refunds"]
            if not isinstance(found, list) or len(found) > 1:
                raise ValueError
            return _refund(found[0], refund_id, refund) if found else None
        except (KeyError, TypeError, ValueError):
            raise UnreadableAnswer from None
