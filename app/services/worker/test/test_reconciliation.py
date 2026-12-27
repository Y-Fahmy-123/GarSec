"""TC-PAY-3.1 and the retention half of TC-PAY-2.3 (T-MON-04, 16, 19)."""
from datetime import datetime, timedelta, timezone

import pytest

from src.http.safe_client import SafeClient
from src.provider import Provider, UnreadableAnswer
from src.reconciliation import reconcile
from .conftest import answer_json

OLD = datetime.now(timezone.utc) - timedelta(hours=2)


def theirs(name, amount=2500, currency="USD", status="succeeded", refunded=0, created_at=OLD):
    return {"id": name, "amount": amount, "currency": currency, "status": status, "amountRefunded": refunded, "createdAt": created_at.isoformat()}


@pytest.fixture
def add(world):
    def add(name, organization=None, amount=2500, status="succeeded", created_at=OLD):
        organization = organization or world.organization()
        world.sql("""INSERT INTO payments (organization_id, invoice_id, provider_payment_id, amount, currency, status, created_at)
                     VALUES (%s, %s, %s, %s, 'USD', %s, %s)""", organization["id"], world.invoice(organization, status="sent")["id"], name, amount, status, created_at)
    return add


@pytest.fixture
def provider(web):
    """Answers in pages of two, like the real one does in pages of 100."""
    web.payments = []

    def answer(handler):
        after = handler.path.partition("?after=")[2]
        start = next((i + 1 for i, item in enumerate(web.payments) if item["id"] == after), 0)
        answer_json(handler, {"payments": web.payments[start:start + 2], "hasMore": start + 2 < len(web.payments)})

    web.answer = answer
    return Provider(web.origin, "the-key", SafeClient([web.origin], internal=True))


def alerts(entries):
    return sorted((entry["kind"], entry["providerPaymentId"]) for entry in entries if entry["event"] == "reconciliation.difference" and entry["alert"])


def test_each_difference_raises_an_alert_that_names_the_payment(world, web, provider, recon_database, add, logs):
    add("pay_same")
    add("pay_ours", world.organization("Delta Foods"))
    add("pay_amount", amount=9900)
    add("pay_status", status="failed")
    add("pay_refund")
    add(None)  # recorded with no trace of the provider at all
    add("pay_new_here", created_at=datetime.now(timezone.utc))
    web.payments += [theirs("pay_same"), theirs("pay_theirs"), theirs("pay_amount"), theirs("pay_status"), theirs("pay_refund", refunded=100),
                     theirs("pay_new_there", created_at=datetime.now(timezone.utc))]
    reconcile(recon_database, provider)
    entries = logs()
    expected = [("amount_differs", "pay_amount"), ("only_ours", "pay_ours"), ("only_theirs", "pay_theirs"),
                ("refund_differs", "pay_refund"), ("status_differs", "pay_status")]
    assert [found for found in alerts([entry for entry in entries if entry.get("providerPaymentId")])] == expected
    assert len([entry for entry in entries if entry.get("kind") == "only_ours" and entry["providerPaymentId"] is None and entry["paymentId"]]) == 1
    assert len(world.sql("SELECT * FROM reconciliation_findings")) == 6
    assert {authorization for _, authorization in web.requests} == {"Bearer the-key"}


def test_it_runs_once_a_day_however_often_it_is_asked(world, web, provider, recon_database, add, logs):
    add("pay_ours")
    for _ in range(2):
        reconcile(recon_database, provider)
    assert len(world.sql("SELECT * FROM reconciliation_runs")) == 1 and len(alerts(logs())) == 1
    world.sql("UPDATE reconciliation_runs SET run_date = run_date - 1")
    reconcile(recon_database, provider)
    assert len(world.sql("SELECT * FROM reconciliation_runs")) == 2  # and a difference that's still there is reported again


def test_two_at_once_do_the_work_once(world, web, provider, recon_database, logs):
    class Asking:
        def payments(self):
            reconcile(recon_database, provider)  # a second copy starts while this one is busy
            return provider.payments()

    reconcile(recon_database, Asking())
    assert len(world.sql("SELECT * FROM reconciliation_runs")) == 1
    assert [entry["event"] for entry in logs()] == ["reconciliation.skipped", "reconciliation.finished"]


@pytest.mark.parametrize("bad", [
    {"amount": -1}, {"amount": "2500"}, {"amount": True}, {"amount": 1.5}, {"id": "a b"}, {"status": "ok"}, {"currency": "usd"}, {"createdAt": "2027-01-01"}])
def test_an_unreadable_answer_is_not_a_finished_comparison(world, web, provider, recon_database, bad):
    web.payments += [theirs("pay_1") | bad]
    with pytest.raises(UnreadableAnswer):
        reconcile(recon_database, provider)
    assert world.sql("SELECT * FROM reconciliation_runs") == []


def test_a_provider_that_repeats_a_page_forever_is_stopped(web, provider):
    web.answer = lambda handler: answer_json(handler, {"payments": [theirs("pay_1")], "hasMore": True})
    with pytest.raises(UnreadableAnswer):
        provider.payments()
    assert len(web.requests) == 2


def test_signed_events_are_deleted_after_13_months_and_not_before(world, recon_database):
    for name, age in (("evt_old", "13 months 1 day"), ("evt_kept", "12 months 27 days")):
        world.sql("INSERT INTO provider_events (event_id, type, raw_body, signature, received_at) VALUES (%s, 'x', 'x', 'x', now() - %s::interval)", name, age)
    assert (recon_database.purge_events(), recon_database.purge_events()) == (1, 0)
    assert [row["event_id"] for row in world.sql("SELECT event_id FROM provider_events")] == ["evt_kept"]
