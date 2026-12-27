"""Refunds, from the row to the provider and back: TC-X.13 and TC-X.14 for refunds
(T-MON-15, 24, 25). Also the locks that the API's functions take, with real
connections: TC-RFD-1.1, TC-CRN-1.1 and TC-CRN-1.2 (T-MON-10, 27)."""
import json
import threading
import uuid
from concurrent.futures import ThreadPoolExecutor
from urllib.parse import parse_qs, urlsplit

import psycopg
import pytest

from src.db.database import RefundDatabase
from src.http.safe_client import SafeClient
from src.provider import Provider
from src.reconciliation import reconcile
from src.refunds import perform_refund
from .conftest import answer_json, settings
from .test_queue import client, environment, message, start  # noqa: F401 (start is a fixture)

PAID = 2500


@pytest.fixture
def database():
    return RefundDatabase(settings("duebird_recon"))


@pytest.fixture
def paid(world):
    """A paid invoice and its payment."""
    def paid(organization=None, amount=PAID):
        organization = organization or world.organization()
        invoice = world.invoice(organization, total=amount, status="paid")
        world.sql("UPDATE invoices SET amount_paid = total WHERE id = %s", invoice["id"])
        payment = world.sql("""INSERT INTO payments (organization_id, invoice_id, provider_payment_id, amount, currency, status, created_at)
                               VALUES (%s, %s, %s, %s, 'USD', 'succeeded', now() - interval '1 hour') RETURNING *""",
                            organization["id"], invoice["id"], f"pay_{uuid.uuid4().hex}", amount)[0]
        return {**payment, "organization": organization, "invoice": invoice}
    return paid


def as_api(organization, text, *values, before_commit=lambda: None):
    with psycopg.connect(**settings("duebird_api")) as connection:
        connection.execute("SELECT set_config('app.current_org', %s, true)", [str(organization["id"])])
        row = connection.execute(text, values).fetchone()
        before_commit()
        return row


def request(payment, amount, **options):
    """What the API does. Resolves to the refund's ID, or why there is none."""
    outcome, refund_id, _ = as_api(payment["organization"], "SELECT * FROM request_refund(%s, %s, 'Damaged', %s, false)",
                                   payment["public_id"], amount, payment["organization"]["user"], **options)
    return str(refund_id) if outcome == "requested" else outcome


class Vendor:
    """A provider that honours idempotency keys and can lose its answer."""

    def __init__(self, web):
        self.web, self.refunds, self.asked, self.lose, self.status, self.change = web, {}, [], 0, "succeeded", {}
        web.answer = self.answer
        self.provider = Provider(web.origin, "the-key", SafeClient([web.origin], internal=True, total_seconds=2))

    def answer(self, handler):
        url = urlsplit(handler.path)
        assert handler.headers["Authorization"] == "Bearer the-key"
        if handler.command == "GET":
            self.asked.append("find")
            found = self.refunds.get(parse_qs(url.query)["reference"][0])
            return answer_json(handler, {"refunds": [found | self.change] if found else []})
        self.asked.append("refund")
        body, key = json.loads(self.web.bodies[-1]), handler.headers["Idempotency-Key"]
        if self.status == "refused":
            return answer_json(handler, {}, 422)
        if self.status == "down":
            return answer_json(handler, {}, 503)
        self.refunds.setdefault(key, {"id": f"re_{len(self.refunds) + 1}", "status": self.status, **body})
        if self.lose:
            self.lose -= 1
            return answer_json(handler, {}, 500)
        return answer_json(handler, self.refunds[key] | self.change)

    @property
    def moved(self):
        return sum(refund["amount"] for refund in self.refunds.values())


@pytest.fixture
def vendor(web):
    return Vendor(web)


def refund_row(world, refund_id):
    return world.sql("SELECT * FROM refunds WHERE public_id = %s", refund_id)[0]


def payment_status(world, payment):
    return world.sql("SELECT status FROM payments WHERE id = %s", payment["id"])[0]["status"]


def names(logs):
    return [(entry["event"], entry.get("alert", False)) for entry in logs()]


def test_it_refunds_the_stored_payment_with_the_refunds_own_id_as_the_key(world, web, vendor, database, paid, logs):
    payment = paid()
    refund_id = request(payment, 1000)
    perform_refund(database, vendor.provider, refund_id)
    assert json.loads(web.bodies[0]) == {"reference": refund_id, "paymentId": payment["provider_payment_id"], "amount": 1000, "currency": "USD"}
    assert list(vendor.refunds) == [refund_id]
    row = refund_row(world, refund_id)
    assert (row["status"], row["provider_refund_id"], row["attempts"]) == ("succeeded", "re_1", 1) and row["finished_at"]
    assert payment_status(world, payment) == "partially_refunded"
    perform_refund(database, vendor.provider, request(payment, 1500))
    assert payment_status(world, payment) == "refunded" and vendor.moved == PAID  # two refunds of one payment, both paid
    assert world.invoice_row(payment["invoice"])["amount_paid"] == PAID  # it was paid; what was given back is in refunds
    assert names(logs) == [("refund.succeeded", False)] * 2


def test_running_it_again_pays_once(world, vendor, database, paid):
    refund_id = request(paid(), 1000)
    for _ in range(3):
        perform_refund(database, vendor.provider, refund_id)
    assert vendor.moved == 1000 and vendor.asked == ["refund"]


def test_copies_at_the_same_moment_pay_once(world, vendor, database, paid):
    refund_id = request(paid(), 1000)
    with ThreadPoolExecutor(5) as pool:
        list(pool.map(lambda _: perform_refund(database, vendor.provider, refund_id), range(5)))
    assert vendor.moved == 1000 and refund_row(world, refund_id)["status"] == "succeeded"


def test_a_lost_answer_is_looked_up_before_anything_is_tried_again(world, vendor, database, paid, logs):
    payment = paid()
    refund_id = request(payment, PAID)
    vendor.lose = 1
    perform_refund(database, vendor.provider, refund_id)
    # The money moved and nobody here knows. It stays reserved, so it can't be asked for twice.
    assert refund_row(world, refund_id)["status"] == "pending" and vendor.moved == PAID
    assert request(payment, 1) == "too_much"
    perform_refund(database, vendor.provider, refund_id)
    assert vendor.asked == ["refund", "find"] and vendor.moved == PAID
    assert refund_row(world, refund_id)["status"] == "succeeded" and payment_status(world, payment) == "refunded"
    assert names(logs) == [("refund.unconfirmed", False), ("refund.succeeded", False)]


def test_a_worker_that_dies_after_counting_the_attempt_checks_first(world, vendor, database, paid):
    refund_id = request(paid(), 1000)
    with database.organization(database.organization_of_refund(refund_id)) as refunds:
        assert refunds.start(refund_id)["attempts"] == 0
    perform_refund(database, vendor.provider, refund_id)
    assert vendor.asked == ["find", "refund"] and vendor.moved == 1000


def test_an_unreachable_provider_never_makes_a_refund_fail_and_raises_an_alert(world, vendor, database, paid, logs):
    refund_id = request(paid(), 1000)
    vendor.status = "down"
    waits = []
    for _ in range(9):
        perform_refund(database, vendor.provider, refund_id)
        waits.append(world.sql("SELECT round(extract(epoch FROM next_attempt_at - now()) / 60)::int AS minutes FROM refunds")[0]["minutes"])
    assert waits == [2, 4, 8, 16, 32, 60, 60, 60, 60] and refund_row(world, refund_id)["status"] == "pending"
    assert names(logs) == [("refund.unconfirmed", False)] * 2 + [("refund.unconfirmed", True)] * 7


@pytest.mark.parametrize("status", ["refused", "failed"])
def test_a_refund_the_provider_refuses_can_be_asked_for_again(world, vendor, database, paid, logs, status):
    payment = paid()
    refund_id = request(payment, PAID)
    vendor.status = status
    perform_refund(database, vendor.provider, refund_id)
    assert refund_row(world, refund_id)["status"] == "failed" and payment_status(world, payment) == "succeeded"
    assert names(logs) == [("refund.failed", True)]
    vendor.status = "succeeded"
    perform_refund(database, vendor.provider, refund_id)  # settled is settled
    assert vendor.asked == ["refund"]
    assert uuid.UUID(request(payment, PAID))


def test_a_refund_the_provider_is_still_working_on_waits(world, vendor, database, paid):
    refund_id = request(paid(), 1000)
    vendor.status = "pending"
    perform_refund(database, vendor.provider, refund_id)
    assert refund_row(world, refund_id)["status"] == "pending"
    vendor.refunds[refund_id]["status"] = "succeeded"
    perform_refund(database, vendor.provider, refund_id)
    assert vendor.asked == ["refund", "find"] and refund_row(world, refund_id)["status"] == "succeeded"


@pytest.mark.parametrize("change", [
    {"reference": str(uuid.uuid4())}, {"paymentId": "pay_other"}, {"amount": 999}, {"amount": True}, {"amount": "1000"}, {"currency": "EGP"},
    {"status": "done"}, {"status": None}, {"id": "a b"}, {"id": None}])
def test_an_answer_about_anything_else_settles_nothing(world, vendor, database, paid, logs, change):
    refund_id = request(paid(), 1000)
    vendor.change = change
    for _ in range(2):  # the answer to the request, and to the question about it
        perform_refund(database, vendor.provider, refund_id)
    assert refund_row(world, refund_id)["status"] == "pending"
    assert names(logs) == [("refund.unconfirmed", True)] * 2


def test_a_job_for_a_row_that_is_not_there_or_not_pending_asks_nobody(world, vendor, database, paid, logs):
    perform_refund(database, vendor.provider, str(uuid.uuid4()))
    refund_id = request(paid(), 1000)
    world.sql("UPDATE refunds SET status = 'failed', finished_at = now()")  # stopped after it was queued (T-MON-24)
    perform_refund(database, vendor.provider, refund_id)
    assert vendor.asked == [] and names(logs) == [("refund.ignored", False)] * 2


def test_the_sweep_takes_new_and_overdue_refunds_once(world, database, paid):
    first, second = request(paid(), 1), request(paid(), 1)
    assert set(database.take_due_refunds(10)) == {first, second}
    assert database.take_due_refunds(10) == []  # their jobs are on their way
    world.sql("UPDATE refunds SET next_attempt_at = now()")
    world.sql("UPDATE refunds SET status = 'failed', finished_at = now() WHERE public_id = %s", second)
    assert database.take_due_refunds(10) == [first]


def test_the_money_worker_does_what_the_row_says_and_refuses_any_other_message(world, vendor, web, paid, start):  # noqa: F811
    payment = paid()
    refund_id = request(payment, 1000)
    worker = start("money", environment("money", PAYMENT_PROVIDER_URL=web.origin, PAYMENT_PROVIDER_IS_MOCK="true", PAYMENT_PROVIDER_KEY="the-key"))
    worker.wait_for("ready.")
    queue = client("money")
    for bad in ({"refund_id": refund_id, "amount": 2500}, {"refund_id": 1}, {"payment_id": refund_id}, {}):
        queue.lpush("money", json.dumps(message(task="money.refund", **bad)))
    worker.wait_for('"error": "InvalidJob"', times=4)
    assert vendor.asked == []
    # The scheduler asks, and the worker finds the row by itself (SC-X.18).
    client("beat").lpush("money", json.dumps(message(task="money.sweep_refunds")))
    worker.wait_for('"refund.succeeded"')
    queue.lpush("money", json.dumps(message(task="money.refund", refund_id=refund_id)))
    worker.wait_for('"refund.ignored"')
    assert vendor.moved == 1000 and payment_status(world, payment) == "partially_refunded"
    assert "NOPERM" not in worker.log and "no permissions" not in worker.log and "the-key" not in worker.log


def test_the_scheduler_asks_for_the_sweep_on_the_money_queue(monkeypatch):
    for name, value in environment("beat").items():
        monkeypatch.setenv(name, value)
    from src.beat import app
    entry = app.conf.beat_schedule["sweep-refunds"]
    assert (entry["task"], entry["options"]["queue"]) == ("money.sweep_refunds", "money") and entry["schedule"] <= 60


# --- Reconciliation, now that refunds have amounts (SC-PAY-3.1) ---

@pytest.mark.parametrize("theirs, differs", [(0, True), (999, True), (1000, False), (1500, False), (1501, True)])
def test_reconciliation_compares_refunded_amounts(world, web, recon_database, database, vendor, paid, logs, theirs, differs):
    """1000 is done, and 500 is on its way, so the provider may have either."""
    payment = paid()
    perform_refund(database, vendor.provider, request(payment, 1000))
    request(payment, 500)
    item = {"id": payment["provider_payment_id"], "amount": PAID, "currency": "USD", "status": "succeeded", "amountRefunded": theirs,
            "createdAt": payment["created_at"].isoformat()}
    web.answer = lambda handler: answer_json(handler, {"payments": [item], "hasMore": False})
    reconcile(recon_database, vendor.provider)
    assert [entry["kind"] for entry in logs() if entry["event"] == "reconciliation.difference"] == (["refund_differs"] if differs else [])


# --- The API's functions, with real locks ---

def wait_until_blocked(world, count=1):
    for _ in range(200):
        if world.sql("SELECT count(*) AS n FROM pg_stat_activity WHERE usename = 'duebird_api' AND wait_event_type = 'Lock'")[0]["n"] >= count:
            return
        threading.Event().wait(0.02)
    pytest.fail("nobody waits for the lock")


def test_a_second_refund_waits_for_the_first_and_then_counts_it(world, paid):
    """SC-RFD-1.1. Without the row lock both would see an untouched payment."""
    payment = paid()
    with ThreadPoolExecutor(2) as pool:
        def meanwhile():
            meanwhile.other = pool.submit(request, payment, PAID)
            wait_until_blocked(world)
        assert uuid.UUID(request(payment, PAID, before_commit=meanwhile))
        assert meanwhile.other.result() == "too_much"
    assert len(world.sql("SELECT * FROM refunds")) == 1


def test_twenty_refunds_at_once_never_pass_the_captured_amount(world, paid):
    payment = paid()
    with ThreadPoolExecutor(20) as pool:
        outcomes = list(pool.map(lambda _: request(payment, 300), range(20)))
    assert outcomes.count("too_much") == 12
    assert world.sql("SELECT sum(amount) AS total FROM refunds")[0]["total"] == 2400


def test_twenty_credit_notes_at_once_never_pass_the_total(world, paid):
    payment = paid()
    organization = payment["organization"]
    customer = world.sql("INSERT INTO customers (organization_id, name) VALUES (%s, 'C') RETURNING id", organization["id"])[0]["id"]
    invoice = world.sql("UPDATE invoices SET customer_id = %s WHERE id = %s RETURNING public_id", customer, payment["invoice"]["id"])[0]["public_id"]
    with ThreadPoolExecutor(20) as pool:
        outcomes = list(pool.map(lambda _: as_api(organization, "SELECT outcome FROM issue_credit_note(%s, 300, 'Goodwill', %s)", invoice, organization["user"])[0], range(20)))
    assert (outcomes.count("issued"), outcomes.count("too_much")) == (8, 12)
    assert world.invoice_row(payment["invoice"])["amount_credited"] == 2400
    assert world.sql("SELECT credit_balance FROM customers")[0]["credit_balance"] == 2400


def test_a_copy_with_the_same_key_waits_for_the_first_answer(world):
    """The statement of src/db/repositories.js, `idempotency.claim`."""
    organization, key = world.organization(), str(uuid.uuid4())
    claim = """INSERT INTO idempotency_keys (organization_id, key, fingerprint) VALUES (%s, %s, sha256('x'))
               ON CONFLICT (organization_id, key) DO NOTHING RETURNING id"""
    with ThreadPoolExecutor(1) as pool:
        def meanwhile():
            meanwhile.other = pool.submit(as_api, organization, claim, organization["id"], key)
            wait_until_blocked(world)
        assert as_api(organization, claim, organization["id"], key, before_commit=meanwhile)
        assert meanwhile.other.result() is None
