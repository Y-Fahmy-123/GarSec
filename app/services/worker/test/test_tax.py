"""TC-PDF-1.2, TC-X.11 for the tax provider, and SC-INV-1.1 with tax
(T-WRK-22, T-WRK-31)."""
import json
import random
from decimal import Decimal
from fractions import Fraction

import pytest

from src.http.safe_client import SafeClient
from src.sending import send_invoice
from src.tax import TaxProvider, TaxUnavailable, read_answer, tax_amount
from .conftest import answer_json

GOOD = {"rate": "14.00", "jurisdictionCode": "EG", "jurisdictionName": "Egypt"}


@pytest.fixture
def provider(web):
    web.value = dict(GOOD)
    web.answer = lambda handler: answer_json(handler, web.value)
    return TaxProvider(web.origin, "the-key", SafeClient([web.origin], internal=True, total_seconds=0.5))


@pytest.fixture
def run(database, mailer, provider):
    return lambda send_id: send_invoice(database, mailer, "https://pay.duebird.test", provider, send_id)


def test_the_tax_is_added_to_the_stored_totals_when_the_invoice_goes_out(world, web, smtp, run):
    organization = world.organization()
    invoice = world.invoice(organization, total=3333)
    run(world.send(organization, invoice))
    row = world.invoice_row(invoice)
    assert (row["status"], row["subtotal"], row["tax"], row["total"]) == ("sent", 3333, 467, 3800)
    assert (row["tax_rate"], row["tax_jurisdiction_code"], row["tax_jurisdiction"]) == (Decimal(14), "EG", "Egypt")
    assert b"USD 38.00" in smtp.messages[0]
    # What the vendor was told: no names, addresses or tax IDs.
    [question] = map(json.loads, web.bodies)
    place = {"country": None, "postalCode": None}
    assert question == {"seller": place, "buyer": place, "category": "services", "amount": 3333, "currency": "USD"}
    assert web.requests == [("/v1/calculate", "Bearer the-key")]


def test_fields_nobody_asked_for_are_dropped(world, web, run, logs):
    web.value |= {"jurisdictionName": "<b>Egypt</b>", "note": "<script>alert(1)</script>", "total": 1, "amount": 0, "logo": "http://internal/"}
    organization = world.organization()
    invoice = world.invoice(organization)
    run(world.send(organization, invoice))
    row = world.invoice_row(invoice)
    assert (row["total"], row["tax_jurisdiction"]) == (2850, "<b>Egypt</b>")  # text, for the template to escape
    assert "script" not in str(row) and "internal" not in str(row) and "script" not in str(logs())


BAD = [
    {"rate": 14}, {"rate": 0.14}, {"rate": "-1"}, {"rate": "50.01"}, {"rate": "99"}, {"rate": "1e1"}, {"rate": "NaN"}, {"rate": "14.00001"}, {"rate": "١٤"}, {"rate": " 14"},
    {"rate": None}, {"rate": ["14"]}, {"rate": "<b>14</b>"}, {"jurisdictionCode": "XX"}, {"jurisdictionCode": "eg"}, {"jurisdictionCode": None}, {"jurisdictionCode": ["EG"]},
    {"jurisdictionName": ""}, {"jurisdictionName": " "}, {"jurisdictionName": "x" * 101}, {"jurisdictionName": 5}, {"jurisdictionName": "a\nb"},
    {"jurisdictionName": "a\u202eb"}, {"jurisdictionName": "a\0b"}, {"jurisdictionName": None}]


@pytest.mark.parametrize("change", BAD, ids=str)
def test_an_answer_that_breaks_the_schema_is_refused(change):
    read_answer(dict(GOOD), 100)  # control
    with pytest.raises(TaxUnavailable):
        read_answer(GOOD | change, 100)


def test_other_shapes_are_refused_and_so_is_a_total_that_is_too_large():
    for answer in (None, [], [GOOD], "14", 14, {}, {"rate": "14"}):
        with pytest.raises(TaxUnavailable):
            read_answer(answer, 100)
    assert read_answer(GOOD, 87_719_298_245).amount + 87_719_298_245 == 99_999_999_999
    with pytest.raises(TaxUnavailable, match="total_too_large"):
        read_answer(GOOD, 87_719_298_247)


def broken(handler):
    handler.send_response(200)
    handler.end_headers()
    handler.wfile.write(b"<html>")


def silent(handler):
    import time
    time.sleep(1)


@pytest.mark.parametrize("answer", [
    lambda handler: answer_json(handler, GOOD | {"rate": 14}), lambda handler: answer_json(handler, GOOD, 500), broken, silent,
    lambda handler: answer_json(handler, GOOD, 302, [("Location", "/v1/elsewhere")])], ids=["wrong type", "error", "html", "silence", "redirect"])
def test_without_a_usable_answer_the_invoice_stays_a_draft_and_nobody_is_emailed(world, web, smtp, database, run, logs, answer):
    web.answer = answer
    organization = world.organization()
    invoice = world.invoice(organization)
    before = world.invoice_row(invoice)
    send_id = world.send(organization, invoice)
    for attempt in (1, 2, 3):
        assert world.send_row(send_id)["status"] == "queued"
        run(send_id)
        assert world.send_row(send_id)["attempts"] == attempt
    row = world.send_row(send_id)
    assert (row["status"], row["error"]) == ("failed", "tax_unavailable")
    assert world.invoice_row(invoice) == before and before["status"] == "draft"
    assert smtp.messages == [] and world.sql("SELECT * FROM pay_links") == []
    assert "/v1/elsewhere" not in [path for path, _ in web.requests]
    assert sum(entry["event"] == "invoice.held_for_tax" and entry["alert"] for entry in logs()) == 3
    # When the provider is back, a new send goes out.
    web.answer = lambda handler: answer_json(handler, GOOD)
    run(world.send(organization, invoice))
    assert world.invoice_row(invoice)["status"] == "sent" and len(smtp.messages) == 1


def test_a_real_provider_is_only_called_over_public_https(world, web, database, mailer, smtp):
    """The settings general.py uses when TAX_PROVIDER_IS_MOCK isn't set (SC-X.11)."""
    for origin, addresses in (("https://tax.test", ["127.0.0.1"]), ("https://tax.test", ["169.254.169.254"]), (web.origin, ["127.0.0.1"])):
        client = SafeClient([origin], lookup=lambda *_, answer=addresses: answer, total_seconds=3)
        with pytest.raises(TaxUnavailable):
            TaxProvider(origin, "the-key", client).tax_on(100, "USD")
    assert web.requests == []


def test_a_second_send_asks_again_and_an_issued_invoice_keeps_its_tax(world, web, smtp, run):
    organization = world.organization()
    invoice = world.invoice(organization, total=1000)
    smtp.rcpt_answer = "550 no"
    run(world.send(organization, invoice))
    assert world.sql("SELECT error FROM invoice_sends")[0]["error"] == "email_refused"
    web.value["rate"], smtp.rcpt_answer = "5", "250 ok"
    run(world.send(organization, invoice))
    assert world.invoice_row(invoice)["total"] == 1050
    world.sql("UPDATE invoice_sends SET uncertain = true")
    web.value["rate"] = "50"
    run(world.send(organization, invoice))
    assert (world.invoice_row(invoice)["total"], len(smtp.messages), len(web.requests)) == (1050, 2, 2)


def test_the_database_refuses_to_change_the_amounts_of_an_issued_invoice(world, database):
    import psycopg
    organization = world.organization()
    invoice, draft = world.invoice(organization, status="sent"), world.invoice(organization)
    with database.organization(organization["id"]) as sends:
        sends._run("UPDATE invoices SET tax = 1, total = subtotal + 1 WHERE organization_id = %(organization)s AND id = %(id)s", id=draft["id"])  # control
    with pytest.raises(psycopg.errors.InsufficientPrivilege, match="final"), database.organization(organization["id"]) as sends:
        sends._run("UPDATE invoices SET tax = 1, total = subtotal + 1 WHERE organization_id = %(organization)s AND id = %(id)s", id=invoice["id"])


def test_rounding_matches_exact_arithmetic():
    numbers = random.Random(1)
    for _ in range(5000):
        subtotal = numbers.choice([0, 1, 49, 50, 99_999_999_999, numbers.randrange(10**11)])
        rate = Decimal(numbers.randrange(500_001)).scaleb(-4)
        exact = subtotal * Fraction(rate) / 100
        assert tax_amount(subtotal, rate) == (exact + Fraction(1, 2)).__floor__()
