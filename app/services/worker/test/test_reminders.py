"""Reminders, from the schedule or the API's row to the message: TC-REM-2.2, TC-X.13 and
TC-X.14 for reminders (T-WRK-02, 14, 16, 24), with the mock SMS provider itself."""
import email
import json
import re
import threading
import uuid
from concurrent.futures import ThreadPoolExecutor
from email.policy import default
from hashlib import sha256

import pytest

from src.http.safe_client import SafeClient
from src.mail import NotDelivered
from src.reminders import plan_reminders, send_reminder
from src.sms import SmsProvider
from .conftest import answer_json
from .test_queue import client, environment, message, start  # noqa: F401 (start is a fixture)

PAY = "https://pay.duebird.test"
PHONE = "+201000000001"
MOCK = "http://sms-provider:8080"


def provider(url, key="sms-key"):
    return SmsProvider(url, key, SafeClient([url], internal=True, total_seconds=2))


@pytest.fixture
def run(database, mailer):
    return lambda message_id, sms=None: send_reminder(database, mailer, sms or provider(MOCK), PAY, message_id)


def owed(world, organization, days_late=3, contact=("payer@x.test", PHONE), status="sent"):
    """An invoice that was due `days_late` days ago, and its customer."""
    invoice = world.invoice(organization, status=status)
    customer = world.sql("INSERT INTO customers (organization_id, name, email, phone) VALUES (%s, 'Cairo Books', %s, %s) RETURNING id", organization["id"], *contact)[0]
    world.sql("UPDATE invoices SET customer_id = %s, due_date = (now() AT TIME ZONE 'UTC')::date - %s::int WHERE id = %s", customer["id"], days_late, invoice["id"])
    return invoice


def ask(world, organization, invoice, channel="email", recipient=None):
    """What the API does when a person asks."""
    reminder = world.sql("INSERT INTO reminders (organization_id, invoice_id, requested_by) VALUES (%s, %s, %s) RETURNING id", organization["id"], invoice["id"], organization["user"])[0]
    return str(world.sql("INSERT INTO reminder_messages (organization_id, reminder_id, channel, recipient) VALUES (%s, %s, %s, %s) RETURNING public_id",
                         organization["id"], reminder["id"], channel, recipient or ("payer@x.test" if channel == "email" else PHONE))[0]["public_id"])


def schedule(world, organization, days=(3,), channels=("email",), enabled=True):
    world.sql("""INSERT INTO reminder_settings (organization_id, enabled, days_after_due, channels) VALUES (%s, %s, %s, %s)
                 ON CONFLICT (organization_id) DO UPDATE SET enabled = EXCLUDED.enabled, days_after_due = EXCLUDED.days_after_due, channels = EXCLUDED.channels""",
              organization["id"], enabled, list(days), list(channels))


def row(world, message_id):
    return world.sql("SELECT * FROM reminder_messages WHERE public_id = %s", message_id)[0]


def links(world):
    return world.sql("SELECT * FROM pay_links")


def texted(message_id):
    """What the mock provider has under that ID."""
    answer = SafeClient([MOCK], internal=True).get_json(f"{MOCK}/v1/messages?reference={message_id}", {"Authorization": "Bearer sms-key"})
    return answer["messages"]


# --- What goes out ---

def test_an_email_says_what_is_owed_and_holds_links_of_its_own(world, smtp, run, logs):
    organization = world.organization("Nile\r\nBcc: victim@x.test\u202e Design")
    invoice = owed(world, organization)
    world.sql("UPDATE invoices SET status = 'partially_paid', amount_paid = 500 WHERE id = %s", invoice["id"])
    message_id = ask(world, organization, invoice)
    run(message_id)
    sent = email.message_from_bytes(*smtp.messages, policy=default)
    text = sent.get_content()
    assert (sent["To"], sent["Bcc"], sent.get_content_type()) == ("payer@x.test", None, "text/plain")
    assert "USD 20.00" in text and invoice["number"] in text and '"Nile Bcc: victim@x.test Design"' in text
    assert "note" not in text and "Cairo Books" not in text  # nothing that the invoice email didn't say
    [pay], [report] = re.findall(rf"{PAY}/pay#token=([\w-]{{43}})\s", text), re.findall(rf"{PAY}/report#token=([\w-]{{43}})\s", text)
    [link] = links(world)
    assert (link["token_hash"], link["report_token_hash"]) == (sha256(pay.encode()).digest(), sha256(report.encode()).digest())
    assert link["invoice_id"] == invoice["id"] and link["send_id"] is None
    assert row(world, message_id)["status"] == "sent"
    for secret in (pay, report, "payer@x.test"):
        assert secret not in str(logs())


def test_a_text_message_is_short_and_reaches_the_provider_once(world, run, logs):
    organization = world.organization("شركة النيل للتصميم والطباعة والنشر والتوزيع")
    invoice = owed(world, organization)
    message_id = ask(world, organization, invoice, "sms")
    for _ in range(2):
        run(message_id)
    [sent] = texted(message_id)
    [token] = re.findall(rf"{PAY}/pay#token=([\w-]{{43}})$", sent["text"])
    assert sent["to"] == PHONE and "USD 25.00" in sent["text"] and invoice["number"] in sent["text"] and len(sent["text"]) < 240
    assert "Cairo Books" not in sent["text"] and "note" not in sent["text"]
    [link] = links(world)
    assert (link["token_hash"], link["report_token_hash"], row(world, message_id)["status"]) == (sha256(token.encode()).digest(), None, "sent")
    assert token not in str(logs()) and PHONE not in str(logs())


@pytest.mark.parametrize("change", ["status = 'paid', amount_paid = total", "status = 'void'", "amount_credited = total", "status = 'draft', issued_at = NULL"])
@pytest.mark.parametrize("channel", ["email", "sms"])
def test_nothing_is_sent_once_nothing_is_owed(world, smtp, run, change, channel):
    organization = world.organization()
    invoice = owed(world, organization)
    message_id = ask(world, organization, invoice, channel)
    world.sql(f"UPDATE invoices SET {change} WHERE id = %s", invoice["id"])
    run(message_id)
    assert row(world, message_id)["status"] == "cancelled" and smtp.messages == [] and texted(message_id) == [] and links(world) == []


def test_the_row_decides_not_the_job(world, smtp, run):
    organization = world.organization()
    message_id = ask(world, organization, owed(world, organization))
    run(str(uuid.uuid4()))
    assert row(world, message_id)["status"] == "queued"
    world.sql("UPDATE reminder_messages SET recipient = NULL")  # the customer was deleted
    run(message_id)
    assert row(world, message_id)["status"] == "cancelled" and smtp.messages == []


# --- Once each ---

@pytest.mark.parametrize("channel", ["email", "sms"])
def test_copies_of_the_job_send_one_message(world, smtp, run, channel):
    organization = world.organization()
    message_id = ask(world, organization, owed(world, organization), channel)
    with ThreadPoolExecutor(8) as pool:
        list(pool.map(run, [message_id] * 8))
    assert row(world, message_id)["attempts"] == 1 and len(links(world)) == 1
    assert len(smtp.messages if channel == "email" else texted(message_id)) == 1


class Killed(BaseException):
    pass


def cut_off(world):
    world.sql("UPDATE reminder_messages SET claimed_at = now() - interval '11 minutes', next_attempt_at = now()")


@pytest.mark.parametrize("left", [True, False])
def test_a_worker_that_dies_never_causes_a_second_email(world, database, mailer, smtp, run, left):
    organization = world.organization()
    message_id = ask(world, organization, owed(world, organization))

    class Dying:
        def send(self, *content):
            if left:
                mailer.send(*content)
            raise Killed

    with pytest.raises(Killed):
        send_reminder(database, Dying(), None, PAY, message_id)
    run(message_id)  # while the first might still be alive
    assert row(world, message_id)["status"] == "sending"
    cut_off(world)
    assert database.take_due_reminder_messages(10) == [message_id]
    run(message_id)
    assert (row(world, message_id)["status"], row(world, message_id)["uncertain"], len(smtp.messages)) == ("sent", True, int(left))


@pytest.mark.parametrize("left", [True, False])
def test_a_worker_that_dies_asks_the_provider_before_it_sends_a_text_again(world, database, run, left):
    organization = world.organization()
    message_id = ask(world, organization, owed(world, organization), "sms")

    class Dying:
        def send(self, *content):
            if left:
                provider(MOCK).send(*content)
            raise Killed

    with pytest.raises(Killed):
        send_reminder(database, None, Dying(), PAY, message_id)
    [link] = links(world)
    cut_off(world)
    run(message_id)
    if left:
        assert row(world, message_id)["status"] == "sent" and not row(world, message_id)["uncertain"]
        assert links(world) == [link]  # the one that the person has
    else:
        assert row(world, message_id)["status"] == "queued" and links(world) == []
        assert database.take_due_reminder_messages(10) == [message_id]
        run(message_id)
        assert row(world, message_id)["status"] == "sent" and row(world, message_id)["attempts"] == 2
    [sent] = texted(message_id)
    assert sha256(sent["text"][-43:].encode()).digest() == links(world)[0]["token_hash"]


def answers(web, posts, finds=None):
    def answer(handler):
        reply = posts if handler.command == "POST" else finds
        return reply(handler) if callable(reply) else answer_json(handler, *reply)
    web.answer = answer
    return provider(web.origin)


@pytest.mark.parametrize("reply", [
    ({}, 500), ({}, 503), ({}, 302, [("Location", "http://postgres:5432/")]), ({"id": 7, "reference": None}, 200), ("<b>sent</b>", 200), ({"id": "x", "reference": "another"}, 200), lambda handler: None])
def test_an_unclear_answer_is_neither_a_yes_nor_a_reason_to_send_again(world, web, run, reply):
    organization = world.organization()
    message_id = ask(world, organization, owed(world, organization), "sms")
    sms = answers(web, reply, ({"messages": [{"reference": message_id}]}, 200))
    run(message_id, sms)
    run(message_id, sms)
    assert (row(world, message_id)["status"], len(web.bodies)) == ("sending", 1)
    cut_off(world)
    run(message_id, sms)
    assert (row(world, message_id)["status"], len(web.bodies)) == ("sent", 1)
    assert all(authorization == "Bearer sms-key" for _, authorization in web.requests)


def test_while_the_provider_cant_say_nothing_is_sent_and_after_a_day_it_ends(world, web, run, logs):
    organization = world.organization()
    message_id = ask(world, organization, owed(world, organization), "sms")
    for finds in (({}, 503), ({"messages": "none"}, 200), ({"messages": [{"reference": "another"}]}, 200)):
        sms = answers(web, ({}, 503), finds)
        run(message_id, sms)
        cut_off(world)
        run(message_id, sms)
        assert row(world, message_id)["status"] == "sending" and len(web.bodies) == 1
    world.sql("UPDATE reminder_messages SET claimed_at = now() - interval '25 hours'")
    run(message_id, sms)
    assert (row(world, message_id)["status"], row(world, message_id)["uncertain"]) == ("sent", True)
    assert any(entry["event"] == "reminder.unconfirmed" and entry.get("alert") for entry in logs())


@pytest.mark.parametrize("channel", ["email", "sms"])
def test_a_clear_no_is_tried_three_times_and_a_final_one_once(world, database, smtp, web, run, channel):
    organization = world.organization()
    sms = answers(web, ({}, 429))
    smtp.rcpt_answer = "451 later"
    message_id = ask(world, organization, owed(world, organization), channel)
    for attempt in (1, 2, 3):
        assert row(world, message_id)["status"] == "queued" and database.take_due_reminder_messages(10) == []
        run(message_id, sms)
        assert row(world, message_id)["attempts"] == attempt and links(world) == []
    assert (row(world, message_id)["status"], row(world, message_id)["error"]) == ("failed", "refused")
    sms = answers(web, ({}, 422))
    smtp.rcpt_answer = "550 no such person"
    message_id = ask(world, organization, owed(world, organization), channel)
    run(message_id, sms)
    assert (row(world, message_id)["status"], row(world, message_id)["attempts"], smtp.messages) == ("failed", 1, [])


def test_the_mock_refuses_a_wrong_key_and_a_number_that_isnt_one():
    for sms, number, permanent in ((provider(MOCK, "wrong"), PHONE, False), (provider(MOCK), "0100", True)):
        with pytest.raises(NotDelivered) as caught:
            sms.send(str(uuid.uuid4()), number, "text")
        assert caught.value.permanent is permanent


# --- The schedule ---

def planned(world, invoice):
    return [entry["days_after_due"] for entry in world.sql("SELECT days_after_due FROM reminders WHERE invoice_id = %s ORDER BY id", invoice["id"])]


def move(world, invoice, days_late):
    world.sql("UPDATE invoices SET due_date = (now() AT TIME ZONE 'UTC')::date - %s::int WHERE id = %s", days_late, invoice["id"])


def test_each_step_makes_one_reminder_on_its_day_and_stops_once_paid(world, database, smtp, run):
    organization = world.organization()
    schedule(world, organization, days=(3, 7, 14, 30))
    invoice = owed(world, organization, days_late=-1)
    seen = {}
    for day in range(-1, 35):
        move(world, invoice, day)
        if day == 20:
            world.sql("UPDATE invoices SET status = 'paid', amount_paid = total WHERE id = %s", invoice["id"])
        for _ in range(3):  # the scheduler asks every 10 minutes
            messages = plan_reminders(database)
            [run(message_id) for message_id in messages]
            if messages:
                seen[day] = seen.get(day, 0) + len(messages)
    assert seen == {3: 1, 7: 1, 14: 1} and len(smtp.messages) == 3


def test_two_schedulers_at_once_make_one_reminder(world, database):
    organization = world.organization()
    schedule(world, organization, channels=("email", "sms"))
    invoices = [owed(world, organization) for _ in range(5)]
    with ThreadPoolExecutor(6) as pool:
        messages = [message_id for batch in pool.map(lambda _: plan_reminders(database), range(6)) for message_id in batch]
    assert len(messages) == len(set(messages)) == 10 and all(planned(world, invoice) == [3] for invoice in invoices)


def test_a_day_or_two_without_a_scheduler_is_made_up_for_and_no_more(world, database):
    organization = world.organization()
    schedule(world, organization, days=(3, 4, 30))
    late = {days: owed(world, organization, days_late=days) for days in (2, 3, 5, 6, 7, 80)}
    for _ in range(2):  # asked again, it doesn't go back to an earlier step
        plan_reminders(database)
    # One each, for the latest step. Turning the schedule on doesn't write to everyone who was ever late.
    assert {days: planned(world, invoice) for days, invoice in late.items()} == {2: [], 3: [3], 5: [4], 6: [4], 7: [], 80: []}


@pytest.mark.parametrize("why", ["off", "draft", "paid", "void", "credited", "not late", "no address", "customer deleted", "no settings"])
def test_no_message_without_a_reason_for_one(world, database, why):
    organization = world.organization()
    if why != "no settings":
        schedule(world, organization, enabled=why != "off")
    invoice = owed(world, organization, days_late=0 if why == "not late" else 3, contact=(None, PHONE) if why == "no address" else ("payer@x.test", PHONE), status=why if why in ("draft", "paid", "void") else "sent")
    if why == "credited":
        world.sql("UPDATE invoices SET amount_credited = total")
    if why == "customer deleted":
        world.sql("DELETE FROM customers")
    for _ in range(2):
        assert plan_reminders(database) == []
    assert world.sql("SELECT * FROM reminder_messages") == []


def test_the_schedule_writes_to_the_customer_of_its_own_organization(world, database):
    one, two = world.organization(), world.organization("Delta Foods")
    schedule(world, one, channels=("email", "sms"))
    schedule(world, two)
    owed(world, one), owed(world, two, contact=("other@x.test", None))
    plan_reminders(database)
    found = world.sql("SELECT organization_id, channel, recipient FROM reminder_messages ORDER BY organization_id, channel")
    assert [tuple(entry.values()) for entry in found] == [(one["id"], "email", "payer@x.test"), (one["id"], "sms", PHONE), (two["id"], "email", "other@x.test")]
    with database.reminders(one["id"]) as reminders:
        foreign = world.sql("SELECT public_id FROM invoices WHERE organization_id = %s", two["id"])[0]["public_id"]
        assert reminders.plan(foreign) == []
        assert {entry["organization_id"] for entry in reminders._connection.execute("SELECT organization_id FROM reminder_messages")} == {one["id"]}  # no filter


def test_the_schedule_keeps_to_200_text_messages_a_day_too(world, database, logs):
    """SC-REM-2.2: whoever asks, a person or the schedule, it's one count."""
    organization = world.organization()
    schedule(world, organization, channels=("email", "sms"))
    first = ask(world, organization, owed(world, organization, days_late=0), "sms")
    reminder = row(world, first)["reminder_id"]
    world.sql("""INSERT INTO reminder_messages (organization_id, reminder_id, channel, recipient, status)
                 SELECT %s, %s, 'sms', '+2011' || (10000000 + n), 'sent' FROM generate_series(1, 156) n""", organization["id"], reminder)  # 157 now
    [owed(world, organization) for _ in range(50)]
    with ThreadPoolExecutor(3) as pool:
        messages = [message_id for batch in pool.map(lambda _: plan_reminders(database), range(3)) for message_id in batch]
    states = world.sql("SELECT channel, status, error, count(*) AS n FROM reminder_messages GROUP BY 1, 2, 3 ORDER BY 1, 2, 3")
    assert [tuple(state.values()) for state in states] == [("email", "queued", None, 50), ("sms", "failed", "sms_limit", 7), ("sms", "queued", None, 44), ("sms", "sent", None, 156)]
    assert len(messages) == 93  # 50 emails, and the 43 texts that were left
    events = [(entry["event"], entry.get("alert")) for entry in logs() if entry["event"].startswith("reminder.sms")]
    assert events.count(("reminder.sms_budget", True)) == 1 and events.count(("reminder.sms_limit", True)) == 7


def test_a_payment_at_the_same_moment_waits_or_wins(world, database, smtp, run):
    """The invoice is locked while the worker decides, so a paid one never gets a reminder
    that was decided on after the payment."""
    organization = world.organization()
    invoice = owed(world, organization)
    message_id = ask(world, organization, invoice)
    with world.connection.transaction():
        world.sql("UPDATE invoices SET status = 'paid', amount_paid = total WHERE id = %s", invoice["id"])
        waiting = threading.Thread(target=run, args=[message_id])
        waiting.start()
        waiting.join(0.5)
        assert waiting.is_alive()
    waiting.join()
    assert row(world, message_id)["status"] == "cancelled" and smtp.messages == []


def test_real_processes_plan_and_send(world, smtp, start):  # noqa: F811
    organization = world.organization()
    schedule(world, organization, channels=("email", "sms"))
    owed(world, organization)
    worker = start("general", environment("general", smtp.server_address[1], SMS_PROVIDER_URL=MOCK, SMS_PROVIDER_IS_MOCK="true"))
    worker.wait_for("ready.")
    client("beat").lpush("general", json.dumps(message(task="general.plan_reminders")))
    worker.wait_for('"reminder.sent"', times=2)
    # One whose job was lost.
    lost = ask(world, organization, owed(world, organization, days_late=0))
    world.sql("UPDATE reminder_messages SET next_attempt_at = now() WHERE public_id = %s", lost)
    client("beat").lpush("general", json.dumps(message(task="general.sweep_reminders")))
    worker.wait_for('"reminder.sent"', times=3)
    assert len(smtp.messages) == 2 and "NOPERM" not in worker.log and PHONE not in worker.log and "#token" not in worker.log
