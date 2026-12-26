"""The payment provider's records, read with the key that only worker-money has."""
import re
from datetime import datetime
from urllib.parse import quote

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
