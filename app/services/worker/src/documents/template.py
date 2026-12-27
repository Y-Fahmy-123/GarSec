"""Fills in the invoice template. Autoescaping is on for every value, whoever wrote it:
a customer, a colleague or a vendor (SC-PDF-1.1). `safe`, `Markup` and anything else
that turns it off are banned by a rule in CI (ADR-006)."""
from base64 import b64encode
from functools import cache
from pathlib import Path

from jinja2 import Environment, FileSystemLoader, StrictUndefined

HERE = Path(__file__).parent
FONTS = [("Regular", 400), ("Bold", 700)]
environment = Environment(loader=FileSystemLoader(HERE), autoescape=True, undefined=StrictUndefined)


def data_uri(kind, content):
    return f"data:{kind};base64,{b64encode(content).decode()}"


@cache
def fonts():
    return [{"family": family, "weight": weight, "source": data_uri("font/woff2", (HERE / "fonts" / f"{family}-{name}.woff2").read_bytes())}
            for family in ("NotoSans", "NotoNaskhArabic") for name, weight in FONTS]


def money(amount):
    # Every invoice is in USD so far, so minor units are always hundredths.
    return f"{amount // 100:,}.{amount % 100:02d}"


def percent(rate):
    return f"{rate.normalize():f}%"


environment.filters.update(money=money, percent=percent)


def invoice_html(content, logo):
    """`logo`: the bytes of the image that the row names, or None. Its type comes from
    the row, where the API put it after reading the file."""
    seller = content["seller"]
    return environment.get_template("invoice.html").render(
        invoice=content["invoice"], lines=content["lines"], seller_name=seller["name"],
        logo=data_uri(seller["logo_type"], logo) if logo else None, fonts=fonts())
