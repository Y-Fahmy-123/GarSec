"""TC-INV-2.1, TC-INV-2.2, TC-X.13, TC-X.14 (T-WRK-02, 03, 05, 07, 15)."""
import email
import re
import threading
import uuid
from email.policy import default
from hashlib import sha256

import psycopg
import pytest

from src.sending import send_invoice
from .conftest import settings

PAY = "https://pay.duebird.test"


@pytest.fixture
def run(database, mailer, no_tax):
    return lambda send_id: send_invoice(database, mailer, PAY, no_tax, send_id)


def text_of(content):
    message = email.message_from_bytes(content, policy=default)
    return message, message.get_content()


def test_the_email_names_the_sender_and_holds_two_links_whose_hashes_are_stored(world, smtp, run, logs):
    organization = world.organization("<b>PayPal</b>")
    invoice = world.invoice(organization, total=123456)
    send_id = world.send(organization, invoice)
    run(send_id)
    message, text = text_of(*smtp.messages)
    assert message.get_content_type() == "text/plain" and not message.is_multipart()
    assert message["To"] == "payer@x.test"
    assert '"<b>PayPal</b>" sent you an invoice through Duebird' in text and "<b>PayPal</b>" in message["Subject"]
    assert "USD 1,234.56" in text and invoice["number"] in text and "2027-01-31" in text and "note" not in text
    [pay], [report] = re.findall(rf"{PAY}/pay#token=([\w-]{{43}})\s", text), re.findall(rf"{PAY}/report#token=([\w-]{{43}})\s", text)
    [link] = world.sql("SELECT * FROM pay_links")
    assert pay != report
    assert (link["token_hash"], link["report_token_hash"]) == tuple(sha256(token.encode()).digest() for token in (pay, report))
    assert link["invoice_id"] == invoice["id"]
    row = world.invoice_row(invoice)
    assert row["status"] == "sent" and row["issued_at"] is not None
    assert world.send_row(send_id)["status"] == "sent"
    # The tokens and the address are in no row and no log.
    everything = str([world.sql(f"SELECT * FROM {table}") for table in ("invoices", "pay_links")]) + str(logs())
    for secret in (pay, report, "payer@x.test"):
        assert secret not in everything


def test_a_name_cannot_add_lines_or_hidden_characters(world, smtp, run):
    organization = world.organization("Nile\r\nBcc: victim@x.test\u202e\u200b\nDesign")
    run(world.send(organization, world.invoice(organization)))
    message, text = text_of(*smtp.messages)
    assert message["Bcc"] is None and '"Nile Bcc: victim@x.test Design"' in text


def test_every_message_has_its_own_link_for_its_own_invoice(world, smtp, run):
    one, two = world.organization(), world.organization("Delta Foods")
    invoices = [world.invoice(one), world.invoice(one), world.invoice(two)]
    for organization, invoice in zip((one, one, two), invoices):
        run(world.send(organization, invoice))
    links = world.sql("SELECT invoice_id, organization_id FROM pay_links ORDER BY id")
    assert [link["invoice_id"] for link in links] == [invoice["id"] for invoice in invoices]
    assert len(smtp.messages) == 3


def test_running_the_job_again_sends_nothing(world, smtp, run, logs):
    organization = world.organization()
    invoice = world.invoice(organization)
    send_id = world.send(organization, invoice)
    run(send_id)
    before = world.invoice_row(invoice)
    run(send_id)
    assert len(smtp.messages) == 1 and world.invoice_row(invoice) == before
    assert ("invoice.send_ignored", "sent") in [(entry["event"], entry.get("reason")) for entry in logs()]


def test_copies_of_the_job_at_the_same_moment_send_one_email(world, smtp, run):
    organization = world.organization()
    send_id = world.send(organization, world.invoice(organization))
    threads = [threading.Thread(target=run, args=[send_id]) for _ in range(8)]
    [thread.start() for thread in threads]
    [thread.join() for thread in threads]
    assert len(smtp.messages) == 1 and world.send_row(send_id)["status"] == "sent"


class Killed(BaseException):
    pass


@pytest.mark.parametrize("email_left", [True, False])
def test_a_worker_that_dies_halfway_never_causes_a_second_email(world, database, mailer, no_tax, smtp, run, logs, email_left):
    organization = world.organization()
    invoice = world.invoice(organization)
    send_id = world.send(organization, invoice)

    class Dying:
        def send(self, *message):
            if email_left:
                mailer.send(*message)
            raise Killed

    with pytest.raises(Killed):
        send_invoice(database, Dying(), PAY, no_tax, send_id)
    run(send_id)  # handed out again, while the first might still be alive
    assert world.send_row(send_id)["status"] == "sending" and world.invoice_row(invoice)["status"] == "draft"
    world.sql("UPDATE invoice_sends SET claimed_at = now() - interval '11 minutes', next_attempt_at = now()")
    assert database.take_due_sends(10) == [send_id]
    run(send_id)
    row = world.send_row(send_id)
    assert (row["status"], row["uncertain"], world.invoice_row(invoice)["status"]) == ("sent", True, "sent")
    assert len(smtp.messages) == int(email_left)
    assert any(entry["event"] == "invoice.send_uncertain" and entry["alert"] for entry in logs())


def test_a_refused_email_is_tried_three_times_then_given_up(world, database, smtp, run):
    organization = world.organization()
    invoice = world.invoice(organization)
    send_id = world.send(organization, invoice)
    smtp.rcpt_answer = "451 later"
    for attempt in (1, 2, 3):
        assert world.send_row(send_id)["status"] == "queued"
        assert database.take_due_sends(10) == []  # not before its time
        run(send_id)
        assert world.send_row(send_id)["attempts"] == attempt and world.sql("SELECT * FROM pay_links") == []
    assert world.send_row(send_id)["status"] == "failed" and world.invoice_row(invoice)["status"] == "draft"
    assert smtp.messages == []


def test_a_permanent_refusal_is_not_tried_again_and_a_later_success_works(world, smtp, run):
    organization = world.organization()
    invoice = world.invoice(organization)
    smtp.rcpt_answer = "550 no such person"
    refused = world.send(organization, invoice)
    run(refused)
    assert world.send_row(refused)["status"] == "failed"
    smtp.rcpt_answer = "250 ok"
    run(world.send(organization, invoice))
    assert len(smtp.messages) == 1 and world.invoice_row(invoice)["status"] == "sent"


def test_a_connection_lost_after_the_message_counts_as_sent(world, smtp, run):
    organization = world.organization()
    invoice = world.invoice(organization)
    send_id = world.send(organization, invoice)
    smtp.data_answer = None
    run(send_id)
    run(send_id)
    row = world.send_row(send_id)
    assert (row["status"], row["uncertain"], len(smtp.messages)) == ("sent", True, 1)


@pytest.mark.parametrize("state", ["void", "paid", "customer deleted", "send cancelled", "missing"])
def test_the_row_decides_not_the_job(world, smtp, run, state):
    organization = world.organization()
    invoice = world.invoice(organization)
    send_id = world.send(organization, invoice)
    if state in ("void", "paid"):
        world.sql("UPDATE invoices SET status = %s, issued_at = now() WHERE id = %s", state, invoice["id"])
    elif state == "customer deleted":
        world.sql("UPDATE invoice_sends SET recipient = NULL")
    elif state == "send cancelled":
        world.sql("UPDATE invoice_sends SET status = 'cancelled'")
    before = world.invoice_row(invoice)
    run(str(uuid.uuid4()) if state == "missing" else send_id)
    assert smtp.messages == [] and world.sql("SELECT * FROM pay_links") == [] and world.invoice_row(invoice) == before
    assert world.send_row(send_id)["status"] == ("queued" if state == "missing" else "cancelled")


def test_an_invoice_voided_while_the_email_is_going_out_stays_void(world, database, mailer, no_tax):
    organization = world.organization()
    invoice = world.invoice(organization)

    class Voiding:
        def send(self, *message):
            world.sql("UPDATE invoices SET status = 'void' WHERE id = %s", invoice["id"])
            mailer.send(*message)

    send_invoice(database, Voiding(), PAY, no_tax, world.send(organization, invoice))
    assert world.invoice_row(invoice)["status"] == "void"


def test_the_sweep_takes_only_what_is_due_and_not_twice(world, database):
    organization = world.organization()
    lost, fresh = (world.send(organization, world.invoice(organization)) for _ in range(2))
    world.sql("UPDATE invoice_sends SET next_attempt_at = now() - interval '1 second' WHERE public_id = %s", lost)
    assert database.take_due_sends(10) == [lost]
    assert database.take_due_sends(10) == []
    assert world.send_row(fresh)["status"] == "queued"


def test_row_level_security_holds_for_the_worker(world, database):
    one, two = world.organization(), world.organization("Delta Foods")
    foreign = world.send(two, world.invoice(two))
    world.send(one, world.invoice(one))
    with database.organization(one["id"]) as sends:
        assert sends.lock(foreign) is None
        rows = sends._connection.execute("SELECT organization_id FROM invoice_sends").fetchall()  # no filter
        assert [row["organization_id"] for row in rows] == [one["id"]]
    with psycopg.connect(**settings("duebird_worker")) as connection, pytest.raises(psycopg.Error, match="current_org"):
        connection.execute("SELECT id, status FROM invoices")
