"""The only way the worker sends text messages (vendor-reviews.md). The provider gets a
phone number and a text, and of its answers only the status of our own message counts."""
import json
from urllib.parse import quote

from .http.safe_client import OutboundError
from .mail import MaybeDelivered, NotDelivered


class SmsProvider:
    def __init__(self, url, key, client):
        self._url, self._key, self._client = url, key, client

    def send(self, message_id, recipient, text):
        """The message's own ID is the idempotency key, so the provider takes it once. Any
        answer but a clear yes or no leaves it unknown whether it did."""
        body = {"reference": message_id, "to": recipient, "text": text}
        try:
            status, answer = self._client.request(
                "POST", f"{self._url}/v1/messages",
                {"Authorization": f"Bearer {self._key}", "Content-Type": "application/json", "Idempotency-Key": message_id}, json.dumps(body).encode())
        except OutboundError:
            raise MaybeDelivered from None
        if 400 <= status < 500:
            raise NotDelivered(permanent=status == 422)
        try:
            if status != 200 or json.loads(answer)["reference"] != message_id:
                raise ValueError
        except (KeyError, TypeError, ValueError, RecursionError):
            raise MaybeDelivered from None

    def has(self, message_id):
        """Whether the provider ever got it. Raises OutboundError if it can't say."""
        answer = self._client.get_json(f"{self._url}/v1/messages?reference={quote(message_id, safe='')}", {"Authorization": f"Bearer {self._key}"})
        try:
            found = answer["messages"]
            if not isinstance(found, list) or any(message["reference"] != message_id for message in found):
                raise ValueError
            return bool(found)
        except (KeyError, TypeError, ValueError):
            raise OutboundError("unreadable") from None
