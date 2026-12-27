"""Webhook delivery: TC-WHK-1.1 to 1.3, TC-X.13, TC-X.14 and TC-X.18 for webhooks (T-WRK-09,
17, 18, 19, 27, 30, AB-42, AB-43)."""
import hashlib
import hmac
import json
import ssl
import subprocess
import threading
import uuid
from concurrent.futures import ThreadPoolExecutor
from functools import partial
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import psycopg
import pytest

from src.http import safe_client
from src.http.safe_client import OutboundError, public_client
from src.webhooks import MAX_ATTEMPTS, PAUSE_AFTER, deliver_webhook, post, signature, signing_secret, wait_minutes
from .conftest import settings
from .test_queue import SIGNING_KEY, client, environment, message, start  # noqa: F401 (start is a fixture)

ALL = ["invoice.sent", "invoice.paid", "invoice.voided", "payment.refunded", "credit_note.issued"]
SECRET_TEXT = "what-an-internal-service-said"


@pytest.fixture
def endpoint(world):
    def endpoint(organization, url="https://hooks.test/in", events=ALL):
        return world.sql("INSERT INTO webhook_endpoints (organization_id, url, events, secret_salt, created_by) VALUES (%s, %s, %s, %s, %s) RETURNING *",
                         organization["id"], url, events, uuid.uuid4().bytes * 2, organization["user"])[0]
    return endpoint


@pytest.fixture
def paid(world):
    """Makes an event the way it happens: an invoice becomes paid."""
    def paid(organization):
        invoice = world.invoice(organization, status="sent")
        world.sql("UPDATE invoices SET status = 'paid', amount_paid = total WHERE id = %s", invoice["id"])
        return str(world.sql("SELECT public_id FROM webhook_deliveries ORDER BY id DESC LIMIT 1")[0]["public_id"])
    return paid


def row(world, delivery_id):
    return world.sql("SELECT * FROM webhook_deliveries WHERE public_id = %s", delivery_id)[0]


def endpoint_row(world, endpoint):
    return world.sql("SELECT * FROM webhook_endpoints WHERE id = %s", endpoint["id"])[0]


class Receiver:
    """Stands in for `post`: keeps what was sent, and answers as told."""

    def __init__(self, answer=200):
        self.answer, self.got = answer, []

    def __call__(self, url, headers, body):
        self.got.append((url, headers, body))
        if isinstance(self.answer, Exception):
            raise self.answer
        return self.answer


def verify(secret, headers, body):
    """What a customer does with a delivery."""
    timestamp, signed = (part.split("=", 1)[1] for part in headers["Duebird-Signature"].split(","))
    return hmac.compare_digest(hmac.new(secret.encode(), timestamp.encode() + b"." + body, hashlib.sha256).hexdigest(), signed)


# --- Signatures ---

def test_a_delivery_is_signed_over_its_time_and_body_with_its_own_endpoints_secret(world, database, endpoint, paid):
    organization = world.organization()
    mine, other = endpoint(organization), endpoint(organization, events=["invoice.voided"])
    delivery_id, receiver = paid(organization), Receiver()
    deliver_webhook(database, SIGNING_KEY, delivery_id, send=receiver, now=lambda: 1800000000.9)
    [(url, headers, body)] = receiver.got
    secret = signing_secret(SIGNING_KEY, mine["secret_salt"])
    assert url == mine["url"] and headers["Duebird-Signature"].startswith("t=1800000000,v1=")
    assert verify(secret, headers, body)
    later = {"Duebird-Signature": headers["Duebird-Signature"].replace("t=1800000000", "t=1800000001")}
    assert not verify(secret, later, body)  # so an old one can't be sent again as new (AB-43)
    assert not verify(secret, headers, body.replace(b"paid", b"void"))
    assert not verify(signing_secret(SIGNING_KEY, other["secret_salt"]), headers, body)
    assert not verify(signing_secret("x" * 32, mine["secret_salt"]), headers, body)
    event = json.loads(body)
    assert (event["id"], event["type"], sorted(event)) == (delivery_id, "invoice.paid", ["createdAt", "data", "id", "type"])
    assert sorted(event["data"]) == ["amountCredited", "amountPaid", "currency", "invoiceId", "number", "status", "total"]
    assert row(world, delivery_id)["status"] == "delivered"


def test_the_api_shows_the_same_secret():
    """The same input as in the API's webhook-endpoints.test.js, and the same secret."""
    assert signing_secret("k" * 32, b"\x07" * 32) == SAME
    assert signature("s", 5, b"body") == hmac.new(b"s", b"5.body", hashlib.sha256).hexdigest()


SAME = "whsec_yvrD2XunbL6MlsWkmsoOLKTklI3H1VHTxboNDcWXvdU"


# --- Where it goes ---

@pytest.fixture
def hooks(tmp_path, monkeypatch):
    """A customer's server, with TLS on port 443, that DNS can move at any time: set
    `hooks.addresses`. For these tests, 127.0.0.2 counts as a public address."""
    certificate, key = tmp_path / "certificate.pem", tmp_path / "key.pem"
    subprocess.run(["openssl", "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", key, "-out", certificate, "-days", "2", "-subj", "/CN=hooks.test",
                    "-addext", "subjectAltName=DNS:hooks.test"], check=True, capture_output=True)

    class Handler(BaseHTTPRequestHandler):
        def do_POST(self):
            server.got.append((self.path, dict(self.headers), self.rfile.read(int(self.headers["Content-Length"]))))
            self.send_response(server.status)
            self.send_header("X-Said", SECRET_TEXT)
            self.send_header("Location", "https://hooks.test/elsewhere")
            self.send_header("Content-Length", str(len(SECRET_TEXT)))
            self.end_headers()
            self.wfile.write(SECRET_TEXT.encode())

        def log_message(self, *_):
            pass

    class Server(ThreadingHTTPServer):
        def handle_error(self, request, client_address):
            pass  # a refused certificate, or a caller that didn't wait for the body

    server = Server(("0.0.0.0", 443), Handler)
    context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    context.load_cert_chain(certificate, key)
    server.socket = context.wrap_socket(server.socket, server_side=True)
    server.got, server.status, server.addresses, server.lookups = [], 200, ["127.0.0.2"], []

    def lookup(host, port):
        server.lookups.append((host, port))
        return server.addresses

    monkeypatch.setenv("SSL_CERT_FILE", str(certificate))
    real = safe_client.is_public_address
    monkeypatch.setattr(safe_client, "is_public_address", lambda address: address == "127.0.0.2" or real(address))
    server.send = partial(post, client=partial(public_client, lookup=lookup))
    threading.Thread(target=server.serve_forever, daemon=True).start()
    yield server
    server.shutdown()
    server.server_close()


def test_the_host_is_looked_up_and_checked_again_on_every_attempt(world, database, endpoint, paid, hooks):
    """SC-WHK-1.1, T-WRK-17: an address that was fine at registration, and moves."""
    organization = world.organization()
    endpoint(organization, "https://hooks.test/in?key=1")
    delivery_id = paid(organization)
    for attempt, inside in enumerate((["127.0.0.1"], ["10.0.0.5"], ["169.254.169.254"], ["127.0.0.2", "127.0.0.1"], ["::ffff:127.0.0.1"]), 1):
        hooks.addresses = inside
        deliver_webhook(database, SIGNING_KEY, delivery_id, send=hooks.send)
        now = row(world, delivery_id)
        assert (now["status"], now["attempts"], now["last_error"]) == ("pending", attempt, "address_refused"), inside
        assert len(hooks.lookups) == attempt  # one each time, so there's no second answer to swap
    assert hooks.got == []
    hooks.addresses = ["127.0.0.2"]  # control: it's the address that was refused
    deliver_webhook(database, SIGNING_KEY, delivery_id, send=hooks.send)
    [(path, headers, _)] = hooks.got
    assert (path, headers["Host"], row(world, delivery_id)["status"]) == ("/in?key=1", "hooks.test", "delivered")


@pytest.mark.parametrize("url", ["https://127.0.0.1/", "https://postgres/", "https://redis:6379/", "http://hooks.test/", "https://localhost/", "https://[::1]/", "https://hooks.test@postgres/"])
def test_the_deployed_client_refuses_an_address_inside_whatever_the_row_says(world, database, endpoint, paid, url):
    """With the real DNS, and a row that never went through the API's own check."""
    organization = world.organization()
    world.sql("ALTER TABLE webhook_endpoints DROP CONSTRAINT IF EXISTS webhook_endpoints_url_check")
    endpoint(organization, url)
    delivery_id = paid(organization)
    deliver_webhook(database, SIGNING_KEY, delivery_id)
    now = row(world, delivery_id)
    assert now["status"] == "pending" and now["last_error"] in ("address_refused", "https_required", "credentials_in_url")


def test_nothing_the_endpoint_answers_is_kept_or_logged(world, database, endpoint, paid, hooks, logs):
    """SC-WHK-1.3, T-WRK-27."""
    organization = world.organization()
    endpoint(organization)
    for status, error in ((500, "answered_500"), (404, "answered_404"), (302, "redirect_refused"), (200, None)):
        hooks.status, delivery_id = status, paid(organization)
        deliver_webhook(database, SIGNING_KEY, delivery_id, send=hooks.send)
        assert row(world, delivery_id)["last_error"] == error
    assert len(hooks.got) == 4  # it did answer, and the redirect wasn't followed
    tables = [name["relname"] for name in world.sql("SELECT relname FROM pg_class WHERE relkind = 'r' AND relnamespace = 'public'::regnamespace")]
    everything = str([world.sql(f'SELECT * FROM "{table}"') for table in tables])
    assert "hooks.test" in everything and SECRET_TEXT not in everything  # control, and the point
    assert SECRET_TEXT not in str(logs())


def test_the_database_has_no_room_for_an_answer(world, database, endpoint, paid):
    organization = world.organization()
    endpoint(organization)
    delivery_id = paid(organization)
    for text in (SECRET_TEXT, "answered_500 <html>", "x" * 40, "Root:x:0:0"):
        with pytest.raises(psycopg.errors.CheckViolation):
            world.sql("UPDATE webhook_deliveries SET last_error = %s WHERE public_id = %s", text, delivery_id)


def test_a_certificate_for_another_name_is_refused(world, database, endpoint, paid, hooks):
    organization = world.organization()
    endpoint(organization, "https://other.test/")
    delivery_id = paid(organization)
    deliver_webhook(database, SIGNING_KEY, delivery_id, send=hooks.send)
    assert (row(world, delivery_id)["last_error"], hooks.got) == ("request_failed", [])


# --- Retries, pauses and repeats ---

def test_every_attempt_has_the_same_event_and_body_and_waits_longer(world, database, endpoint, paid):
    organization = world.organization()
    endpoint(organization)
    delivery_id, receiver = paid(organization), Receiver(503)
    waits = []
    for attempt in range(1, MAX_ATTEMPTS + 1):
        deliver_webhook(database, SIGNING_KEY, delivery_id, send=receiver, now=lambda: 1800000000 + attempt)
        waits.append(world.sql("SELECT round(extract(epoch FROM next_attempt_at - now()) / 60)::int AS wait FROM webhook_deliveries")[0]["wait"])
    assert waits[:-1] == [1, 4, 16, 64, 256, 1024, 1440] == [wait_minutes(attempt) for attempt in range(1, 8)]
    assert (row(world, delivery_id)["status"], len({body for _, _, body in receiver.got}), len({headers["Duebird-Signature"] for _, headers, _ in receiver.got})) == ("failed", 1, 8)
    deliver_webhook(database, SIGNING_KEY, delivery_id, send=receiver)
    assert len(receiver.got) == MAX_ATTEMPTS


def test_20_failures_in_a_row_pause_the_endpoint_and_a_success_starts_the_count_again(world, database, endpoint, paid, logs):
    organization = world.organization()
    mine, other = endpoint(organization, events=["invoice.paid"]), endpoint(organization, events=["invoice.voided"])
    fails = Receiver(OutboundError("timeout"))
    for _ in range(PAUSE_AFTER - 1):
        deliver_webhook(database, SIGNING_KEY, paid(organization), send=fails)
    deliver_webhook(database, SIGNING_KEY, paid(organization), send=Receiver(204))
    assert (endpoint_row(world, mine)["status"], endpoint_row(world, mine)["consecutive_failures"]) == ("active", 0)
    for _ in range(PAUSE_AFTER):
        assert endpoint_row(world, mine)["status"] == "active"
        deliver_webhook(database, SIGNING_KEY, paid(organization), send=fails)
    assert (endpoint_row(world, mine)["status"], endpoint_row(world, other)["status"]) == ("paused", "active")
    assert [entry["alert"] for entry in logs() if entry["event"] == "webhook.endpoint_paused"] == [True]
    # What was waiting is dropped, and nothing new is recorded.
    waiting = str(world.sql("SELECT public_id FROM webhook_deliveries WHERE status = 'pending' LIMIT 1")[0]["public_id"])
    never = Receiver()
    deliver_webhook(database, SIGNING_KEY, waiting, send=never)
    assert row(world, waiting)["status"] == "cancelled" and never.got == []
    before = len(world.sql("SELECT 1 FROM webhook_deliveries"))
    world.sql("UPDATE invoices SET status = 'paid' WHERE id = %s", world.invoice(organization, status="sent")["id"])
    assert len(world.sql("SELECT 1 FROM webhook_deliveries")) == before


def test_a_deleted_endpoint_gets_nothing_more(world, database, endpoint, paid):
    organization = world.organization()
    mine, never = endpoint(organization), Receiver()
    delivery_id = paid(organization)
    world.sql("UPDATE webhook_endpoints SET status = 'deleted' WHERE id = %s", mine["id"])
    deliver_webhook(database, SIGNING_KEY, delivery_id, send=never)
    assert (row(world, delivery_id)["status"], never.got) == ("cancelled", [])


def test_copies_of_the_job_deliver_once(world, database, endpoint, paid):
    organization = world.organization()
    endpoint(organization)
    delivery_id, receiver = paid(organization), Receiver()
    with ThreadPoolExecutor(8) as pool:
        list(pool.map(lambda _: deliver_webhook(database, SIGNING_KEY, delivery_id, send=receiver), range(8)))
    deliver_webhook(database, SIGNING_KEY, str(uuid.uuid4()), send=receiver)  # names nothing
    assert len(receiver.got) == 1


class Killed(BaseException):
    pass


def test_a_worker_that_dies_halfway_tries_again_later_with_the_same_event(world, database, endpoint, paid):
    organization = world.organization()
    endpoint(organization)
    delivery_id, receiver = paid(organization), Receiver()

    def dying(*request):
        receiver(*request)
        raise Killed

    with pytest.raises(Killed):
        deliver_webhook(database, SIGNING_KEY, delivery_id, send=dying)
    deliver_webhook(database, SIGNING_KEY, delivery_id, send=receiver)  # handed out again, while the first might still be alive
    assert len(receiver.got) == 1 and database.take_due_webhook_deliveries(10) == []
    world.sql("UPDATE webhook_deliveries SET claimed_at = now() - interval '11 minutes', next_attempt_at = now(), taken_at = NULL")
    assert database.take_due_webhook_deliveries(10) == [delivery_id]
    deliver_webhook(database, SIGNING_KEY, delivery_id, send=receiver)
    assert {json.loads(body)["id"] for _, _, body in receiver.got} == {delivery_id} and row(world, delivery_id)["status"] == "delivered"
    # One that kills the worker every time ends too.
    world.sql("UPDATE webhook_deliveries SET status = 'sending', attempts = %s, claimed_at = now() - interval '11 minutes'", MAX_ATTEMPTS)
    deliver_webhook(database, SIGNING_KEY, delivery_id, send=receiver)
    assert len(receiver.got) == 2 and row(world, delivery_id)["status"] == "failed"


def test_one_organization_never_has_more_than_10_in_the_queue(world, database, endpoint, paid):
    """T-WRK-09: its slow endpoints don't keep the worker from everyone else."""
    busy, other = world.organization(), world.organization("Delta Foods")
    endpoint(busy), endpoint(other)
    first = [paid(busy) for _ in range(30)]
    theirs = paid(other)
    taken = database.take_due_webhook_deliveries(100)
    assert sorted(taken) == sorted([*first[:10], theirs])
    assert database.take_due_webhook_deliveries(100) == []
    for delivery_id in first[:3]:
        deliver_webhook(database, SIGNING_KEY, delivery_id, send=Receiver())
    deliver_webhook(database, SIGNING_KEY, first[3], send=Receiver(500))  # waits for its next attempt, so it's out of the queue
    assert sorted(database.take_due_webhook_deliveries(100)) == sorted(first[10:14])


def test_sweeps_at_the_same_moment_take_each_one_once(world, database, endpoint, paid):
    for name in ("One", "Two", "Three"):
        organization = world.organization(name)
        endpoint(organization)
        [paid(organization) for _ in range(12)]
    with ThreadPoolExecutor(6) as pool:
        taken = [delivery_id for batch in pool.map(lambda _: database.take_due_webhook_deliveries(100), range(6)) for delivery_id in batch]
    assert (len(taken), len(set(taken))) == (30, 30)


def test_only_this_organizations_rows_can_be_read(world, database, endpoint, paid):
    one, two = world.organization(), world.organization("Delta Foods")
    endpoint(one), endpoint(two)
    mine, foreign = paid(one), paid(two)
    with database.webhooks(one["id"]) as webhooks:
        assert webhooks.start(foreign, MAX_ATTEMPTS) is None
        assert webhooks.start(mine, MAX_ATTEMPTS)["url"]
        for table in ("webhook_endpoints", "webhook_deliveries"):  # no filter
            assert {found["organization_id"] for found in webhooks._connection.execute(f"SELECT organization_id FROM {table}")} == {one["id"]}
    assert row(world, foreign)["status"] == "pending"


def test_real_processes_deliver_from_the_sweep_with_the_deployed_client(world, endpoint, paid, start):  # noqa: F811
    organization = world.organization()
    endpoint(organization, "https://postgres/")
    delivery_id = paid(organization)
    worker = start("general", environment("general"))
    worker.wait_for("ready.")
    client("beat").lpush("general", json.dumps(message(task="general.sweep_webhooks")))
    worker.wait_for('"webhook.failed"')
    assert '"reason": "address_refused"' in worker.log and row(world, delivery_id)["attempts"] == 1
    assert SIGNING_KEY not in worker.log and "whsec_" not in worker.log and "https://postgres" not in worker.log
