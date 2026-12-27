"""Tax from the tax provider. Its answer is input like any other, whoever it comes
from: every field that is kept is checked against the schema in vendor-reviews.md,
and everything else is dropped (SC-PDF-1.2)."""
import json
import re
import unicodedata
from dataclasses import dataclass
from decimal import Decimal

from .http.safe_client import OutboundError
from .log import log

MAX_AMOUNT = 100_000_000_000  # the contract's bound for every amount
RATE = re.compile(r"\d{1,2}(\.\d{1,4})?", re.ASCII)  # percent, as text: never a float
MAX_RATE = Decimal(50)
MAX_NAME = 100
# Where Duebird's customers sell so far. A new market is a decision, not an answer.
JURISDICTIONS = frozenset({"AE", "DE", "EG", "FR", "GB", "SA", "US-CA", "US-NY", "US-TX"})


class TaxUnavailable(Exception):
    """No answer that can be used. The invoice waits as a draft."""

    def __init__(self, reason):
        super().__init__(reason)
        self.reason = reason


@dataclass(frozen=True)
class Tax:
    amount: int
    rate: Decimal
    jurisdiction_code: str
    jurisdiction: str


def tax_amount(subtotal, rate):
    """On the subtotal, in whole minor units, rounded half up, like the API's totals."""
    scaled = int(rate * 10_000)
    return (subtotal * scaled + 500_000) // 1_000_000


def read_answer(answer, subtotal):
    if not isinstance(answer, dict):
        raise TaxUnavailable("invalid")
    rate, code, name = answer.get("rate"), answer.get("jurisdictionCode"), answer.get("jurisdictionName")
    if not isinstance(rate, str) or not RATE.fullmatch(rate) or Decimal(rate) > MAX_RATE:
        raise TaxUnavailable("invalid_rate")
    if not isinstance(code, str) or code not in JURISDICTIONS:
        raise TaxUnavailable("unknown_jurisdiction")
    # Plain text. HTML in it is text too, and the template escapes it.
    if not isinstance(name, str) or not 1 <= len(name) <= MAX_NAME or not name.strip() or any(unicodedata.category(char)[0] == "C" for char in name):
        raise TaxUnavailable("invalid_name")
    ignored = len(answer) - 3
    if ignored:
        log("tax.fields_dropped", count=ignored)
    amount = tax_amount(subtotal, Decimal(rate))
    if subtotal + amount > MAX_AMOUNT:
        raise TaxUnavailable("total_too_large")
    return Tax(amount, Decimal(rate), code, name)


class TaxProvider:
    def __init__(self, url, key, client):
        self._url, self._key, self._client = url, key, client

    def tax_on(self, subtotal, currency):
        # No names, emails or tax IDs (vendor-reviews.md). Duebird doesn't ask anyone
        # for a country or postal code yet, and says so instead of guessing.
        place = {"country": None, "postalCode": None}
        question = {"seller": place, "buyer": place, "category": "services", "amount": subtotal, "currency": currency}
        try:
            answer = self._client.request_json(
                "POST", f"{self._url}/v1/calculate", {"Authorization": f"Bearer {self._key}", "Content-Type": "application/json"},
                json.dumps(question).encode())
        except OutboundError as error:
            raise TaxUnavailable(error.code) from None
        return read_answer(answer, subtotal)
