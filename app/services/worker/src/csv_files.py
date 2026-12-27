"""CSV that is safe to open in a spreadsheet, for reports and exports.

A cell that starts like a formula would run as one, and a customer's name can start with
anything (T-WRK-21). So such a cell gets a single quote in front (SC-RPT-1.3)."""
import csv
import io
import re
from datetime import date, datetime, timezone
from decimal import Decimal

MAX_BYTES = 20 * 1024 * 1024  # the worker holds it in memory

# Also after spaces, line breaks or quotes, which some programs drop, and in the wide forms
# that some take for the same characters.
FORMULA = re.compile(r"[\s\"']*[=+\-@\uff1d\uff0b\uff0d\uff20]|[ \"'\n]*[\t\r]")


class FileTooLarge(Exception):
    pass


def money(amount):
    # Everything is in USD so far, so minor units are always hundredths.
    return Decimal(amount).scaleb(-2)


def cell(value):
    if value is None:
        return ""
    if isinstance(value, datetime):
        value = value.astimezone(timezone.utc).isoformat(timespec="seconds")
    elif isinstance(value, date):
        value = value.isoformat()
    text = str(value)
    return f"'{text}" if FORMULA.match(text) else text


def to_csv(header, rows, max_bytes=MAX_BYTES):
    """`rows`: an iterable, read one by one."""
    raw = io.BytesIO()
    text = io.TextIOWrapper(raw, encoding="utf-8", newline="", write_through=True)
    writer = csv.writer(text, quoting=csv.QUOTE_ALL, lineterminator="\r\n")
    writer.writerow(header)
    for row in rows:
        writer.writerow([cell(value) for value in row])
        if raw.tell() > max_bytes:
            raise FileTooLarge
    return raw.getvalue()
