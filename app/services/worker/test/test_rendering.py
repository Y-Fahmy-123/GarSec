"""TC-PDF-1.1, TC-PDF-1.3 from the worker's side, TC-X.13 and TC-X.14 for PDFs, with the
real renderer and file store (T-WRK-12, T-WRK-22, T-WRK-26, T-WRK-31)."""
import io
import re
import threading
import uuid
from datetime import date, datetime, timezone
from decimal import Decimal
from html.parser import HTMLParser
from pathlib import Path

import pytest
from pypdf import PdfReader

import src
from src.documents.template import environment, invoice_html
from src.files import FileStore, signed_headers
from src.http.safe_client import OutboundError
from src.rendering import RenderingFailed, render_pdf

PIXEL = bytes.fromhex("89504e470d0a1a0a0000000d49484452000000010000000108020000009077 53de0000000c49444154789c63f8cfc0000003010100c9fe92ef0000000049454e44ae426082".replace(" ", ""))
HOSTILE = """"><script>alert(1)</script><img src=http://files:9000/x onerror=alert(1)></style><iframe src='http://postgres:5432'>{{ 7*7 }}{% raw %}&lt;"""


def api_store():
    return FileStore("http://files:9000", "duebird", "duebird-api", "api-password")


def text_of(pdf):
    return re.sub(r"\s+", "", "".join(page.extract_text() for page in PdfReader(io.BytesIO(pdf)).pages))


@pytest.fixture
def issued(world):
    """An issued invoice with one line, tax and a customer. Resolves to its request for a PDF."""
    def issued(name="Nile Design", text="Logo design", status="sent", jurisdiction="Egypt", organization=None):
        organization = organization or world.organization(name)
        invoice = world.invoice(organization)
        customer = world.sql("INSERT INTO customers (organization_id, name, tax_id) VALUES (%s, %s, %s) RETURNING id", organization["id"], text, text)[0]["id"]
        world.sql("INSERT INTO invoice_line_items (organization_id, invoice_id, position, description, quantity, unit_amount) VALUES (%s, %s, 1, %s, 2, 1250)",
                  organization["id"], invoice["id"], text)
        world.sql("""UPDATE invoices SET status = %s, issued_at = now(), customer_id = %s, notes = %s, tax = 350, total = 2850, tax_rate = 14,
                            tax_jurisdiction_code = 'EG', tax_jurisdiction = %s WHERE id = %s""", status, customer, text, jurisdiction, invoice["id"])
        pdf = world.sql("INSERT INTO invoice_pdfs (organization_id, invoice_id) VALUES (%s, %s) RETURNING *", organization["id"], invoice["id"])[0]
        return {"id": str(pdf["public_id"]), "organization": organization, "invoice": invoice,
                "seller": world.sql("SELECT public_id FROM organizations WHERE id = %s", organization["id"])[0]["public_id"]}
    return issued


def stored(request):
    return api_store()._request("GET", "pdfs", request["seller"], request["id"])


def row(world, request):
    return world.sql("SELECT status, attempts FROM invoice_pdfs WHERE public_id = %s", request["id"])[0]


def test_an_invoice_becomes_a_stored_pdf_with_its_logo_and_both_scripts(world, database, files, renderer, issued):
    request = issued(text="شعار Logo")
    logo = uuid.uuid4()
    with pytest.raises(OutboundError, match="403"):  # only the API adds logos
        files._request("PUT", "logos", request["seller"], logo, PIXEL)
    api_store()._request("PUT", "logos", request["seller"], logo, PIXEL)
    world.sql("UPDATE organizations SET logo_id = %s, logo_type = 'image/png' WHERE id = %s", logo, request["organization"]["id"])
    render_pdf(database, files, renderer, request["id"])
    assert row(world, request)["status"] == "ready"
    content = stored(request)
    text = text_of(content)
    for expected in (request["invoice"]["number"], "NileDesign", "Logo", "28.50", "Tax14%", "Egypt", "2027-01-31"):
        assert expected in text, expected
    page = PdfReader(io.BytesIO(content)).pages[0]
    assert len(page.images) == 1
    fonts = {str(font.get_object()["/BaseFont"]) for font in page["/Resources"]["/Font"].values()}
    assert any("NotoSans" in font for font in fonts) and any("NotoNaskhArabic" in font for font in fonts)


class Tags(HTMLParser):
    def __init__(self, html):
        super().__init__()
        self.found, self.attributes = [], set()
        self.feed(html)

    def handle_starttag(self, tag, attributes):
        self.found.append(tag)
        self.attributes |= {name for name, _ in attributes}


def content(value):
    """Every value in the template that comes from outside, all at once."""
    return {
        "invoice": {"number": value, "currency": value, "subtotal": 2500, "tax": 350, "total": 2850, "due_date": date(2027, 1, 31), "issued_at": datetime.now(timezone.utc),
                    "notes": value, "tax_rate": Decimal(14), "tax_jurisdiction": value, "customer_name": value, "customer_tax_id": value},
        "lines": [{"description": value, "quantity": 2, "unit_amount": 1250}],
        "seller": {"public_id": uuid.uuid4(), "name": value, "logo_id": None, "logo_type": None}}


def test_html_in_any_field_stays_text():
    """SC-PDF-1.1, for every field, the tax provider's included (AB-39, AB-40)."""
    plain, hostile = Tags(invoice_html(content("x"), None)), invoice_html(content(HOSTILE), None)
    assert Tags(hostile).found == plain.found  # not one element more
    assert Tags(hostile).attributes == plain.attributes
    escaped = "&#34;&gt;&lt;script&gt;alert(1)&lt;/script&gt;"
    assert hostile.count(escaped) == 9  # number twice, currency, seller, customer, tax ID, line, jurisdiction, notes
    assert "{{ 7*7 }}" in hostile and "49</" not in hostile


def test_hostile_text_in_the_notes_and_the_tax_answer_is_printed_as_text(world, database, files, renderer, issued):
    request = issued(name="<b>PayPal</b>", text=HOSTILE, jurisdiction="<img src=http://postgres:5432/x><b>Egypt</b>")
    render_pdf(database, files, renderer, request["id"])
    text = text_of(stored(request))
    for expected in ("<script>alert(1)</script>", "<b>PayPal</b>", "<imgsrc=http://postgres:5432/x><b>Egypt</b>", "{{7*7}}"):
        assert expected in text, expected
    assert "http" not in str([page.get("/Annots") for page in PdfReader(io.BytesIO(stored(request))).pages])


def test_nothing_turns_escaping_off():
    assert environment.autoescape is True
    for path in Path(src.__file__).parent.rglob("*"):
        if path.suffix in (".py", ".html"):
            code = path.read_text(encoding="utf-8")
            code = code.split('"""', 2)[-1] if path.suffix == ".py" else code  # the text on top may talk about it
            assert not re.search(r"\|\s*safe\b|\bMarkup\b|autoescape\s*(=\s*False|false)|\{%-?\s*autoescape", code), path


def test_the_job_twice_or_at_once_makes_one_pdf(world, database, files, renderer, issued, logs):
    request = issued()
    threads = [threading.Thread(target=render_pdf, args=(database, files, renderer, request["id"])) for _ in range(3)]
    [thread.start() for thread in threads]
    [thread.join() for thread in threads]
    first = stored(request)

    class Never:
        def pdf(self, html):
            pytest.fail("rendered again")

    render_pdf(database, files, Never(), request["id"])
    assert row(world, request) == {"status": "ready", "attempts": 0} and stored(request) == first
    assert ("invoice.pdf_ignored", "not_queued") in [(entry["event"], entry.get("reason")) for entry in logs()]


@pytest.mark.parametrize("state", ["draft", "void", "missing", "failed"])
def test_the_row_decides_not_the_job(world, database, files, issued, state):
    request = issued(status=state if state in ("draft", "void") else "sent")
    if state == "failed":
        world.sql("UPDATE invoice_pdfs SET status = 'failed'")

    class Never:
        def pdf(self, html):
            pytest.fail("rendered")

    render_pdf(database, files, Never(), str(uuid.uuid4()) if state == "missing" else request["id"])
    assert row(world, request)["status"] == ("queued" if state == "missing" else "failed")
    with pytest.raises(OutboundError, match="403"):  # what the store says about a file that isn't there
        stored(request)


def test_failures_are_tried_three_times_then_given_up(world, database, files, issued, logs):
    request = issued()

    class Broken:
        def pdf(self, html):
            raise RenderingFailed

    for attempt in (1, 2, 3):
        assert row(world, request)["status"] == "queued" and database.take_due_pdfs(10) == []
        render_pdf(database, files, Broken(), request["id"])
    assert row(world, request)["status"] == "failed"
    assert [entry.get("alert") for entry in logs() if entry["event"] == "invoice.pdf_failed"] == [None, None, True]


def test_the_sweep_finds_a_lost_request_once(world, database, issued):
    request = issued()
    world.sql("UPDATE invoice_pdfs SET next_attempt_at = now()")
    assert (database.take_due_pdfs(10), database.take_due_pdfs(10)) == ([request["id"]], [])


def test_only_this_organizations_rows_can_be_read(world, database, issued):
    mine, foreign = issued(), issued(name="Delta Foods")
    with database.pdfs(mine["organization"]["id"]) as pdfs:
        assert pdfs.queued(mine["id"]) and pdfs.queued(foreign["id"]) is None
        assert pdfs.content(foreign["invoice"]["id"]) is None
        assert len(pdfs._connection.execute("SELECT id FROM customers").fetchall()) == 1  # no filter


def test_after_the_customer_is_deleted_the_pdf_shows_what_the_law_keeps(world, database, issued):
    request = issued(text="Cairo Books")
    world.sql("UPDATE invoices SET customer_name = 'Kept Name', customer_tax_id = 'EG-9', customer_id = NULL WHERE id = %s", request["invoice"]["id"])
    with database.pdfs(request["organization"]["id"]) as pdfs:
        html = invoice_html(pdfs.content(request["invoice"]["id"]), None)
    assert "Kept Name" in html and "EG-9" in html


def test_a_key_is_made_of_ids_only(files):
    for name in ("../../x", "logo.png", "", "0f8fad5b-d9cb-469f-a165-70867728950e/../x"):
        with pytest.raises(ValueError):
            files.add_pdf(uuid.uuid4(), name, b"x")


def test_requests_are_signed_like_the_apis():
    """The same input as in the API's documents.test.js, and the same signature."""
    headers = signed_headers("PUT", "http://files:9000/duebird/pdfs/a/b", b"%PDF-", {"content-type": "application/pdf"}, "key", "secret",
                             datetime(2026, 12, 27, 1, 2, 3, tzinfo=timezone.utc))
    assert headers["authorization"] == SIGNED


SIGNED = "AWS4-HMAC-SHA256 Credential=key/20261227/us-east-1/s3/aws4_request, SignedHeaders=content-type;host;x-amz-content-sha256;x-amz-date, Signature=14425aec31b2143950424dc2738d854570e633e975348652abc6f9509649d52c"
