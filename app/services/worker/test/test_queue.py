"""TC-X.10 and TC-X.18, with real workers on a real Redis that has the deployed
access rules (T-WRK-04, T-WRK-08, T-MON-17)."""
import base64
import json
import os
import pickle
import subprocess
import sys
import time
import uuid
from pathlib import Path

import pytest
import redis

from .conftest import answer_json

GOLDEN = json.loads((Path(__file__).parent / "published-job.json").read_text())
SIGNING_KEY = "k" * 32
MARK = Path("/tmp/pickle-ran")


def client(user, password=None):
    return redis.Redis(host="redis", username=f"duebird_{user}", password=password or user)


def message(task="general.send_invoice", args=(), **kwargs):
    """The API's own message, with other contents."""
    changed = json.loads(json.dumps(GOLDEN))
    changed["headers"].update(task=task, id=(job := str(uuid.uuid4())), root_id=job)
    changed["properties"].update(correlation_id=job, delivery_tag=job)
    changed["body"] = base64.b64encode(json.dumps([list(args), kwargs, {}]).encode()).decode()
    return changed


class Evil:
    def __reduce__(self):
        return os.system, (f"touch {MARK}",)


def environment(name, smtp_port=1, **extra):
    user = {"general": "duebird_worker", "money": "duebird_recon"}.get(name)
    return {"PATH": os.environ["PATH"], "HOME": "/tmp", "JOBS_REDIS_HOST": "redis", "JOBS_REDIS_PASSWORD": name, "DATABASE_HOST": "postgres",
            "DATABASE_NAME": "duebird", **({"DATABASE_PASSWORD": "test"} if user else {}), "SMTP_HOST": "127.0.0.1", "SMTP_PORT": str(smtp_port),
            "SMTP_FROM": "no-reply@duebird.test", "PAY_URL": "https://pay.duebird.test",
            **({"FILES_URL": "http://files:9000", "FILES_BUCKET": "duebird", "FILES_PASSWORD": "worker-password", "RENDERER_URL": "http://renderer:9000",
                "TAX_PROVIDER_URL": "https://tax.test", "TAX_PROVIDER_KEY": "tax-key",
                "SMS_PROVIDER_URL": "https://sms.test", "SMS_PROVIDER_KEY": "sms-key", "WEBHOOK_SIGNING_KEY": SIGNING_KEY} if name == "general" else {}), **extra}


class Process:
    def __init__(self, name, env, tmp_path):
        self.path = tmp_path / f"{name}.log"
        command = ["beat", "-s", str(tmp_path / "schedule")] if name == "beat" else [
            "worker", "-Q", name, "-c", "1", "--without-gossip", "--without-mingle", "--without-heartbeat"]
        with self.path.open("w") as output:
            self.process = subprocess.Popen([sys.executable, "-m", "celery", "-A", f"src.{name}", command[0], "-l", "INFO", *command[1:]], env=env, stdout=output, stderr=output)

    @property
    def log(self):
        return self.path.read_text()

    def wait_for(self, text, times=1):
        for _ in range(200):
            if self.log.count(text) >= times:
                return
            assert self.process.poll() is None, self.log
            time.sleep(0.1)
        pytest.fail(f"{text!r} never appeared in:\n{self.log}")

    def stop(self):
        self.process.kill()
        self.process.wait()


@pytest.fixture
def start(tmp_path):
    running = []

    def start(name, env):
        running.append(Process(name, env, tmp_path))
        return running[-1]
    yield start
    [process.stop() for process in running]


def test_the_general_worker_runs_the_apis_job_and_refuses_everything_else(world, smtp, web, start):
    MARK.unlink(missing_ok=True)
    web.answer = lambda handler: answer_json(handler, {"rate": "0", "jurisdictionCode": "AE", "jurisdictionName": "Dubai"})
    worker = start("general", environment("general", smtp.server_address[1], TAX_PROVIDER_URL=web.origin, TAX_PROVIDER_IS_MOCK="true"))
    worker.wait_for("ready.")
    queue = client("api")
    organization = world.organization()
    refused = world.send(organization, world.invoice(organization))

    evil = message()
    evil.update({"content-type": "application/x-python-serialize", "content-encoding": "binary",
                 "body": base64.b64encode(pickle.dumps(([Evil()], {}, {}))).decode()})
    queue.lpush("general", json.dumps(evil))
    for bad in ({"send_id": refused, "recipient": "thief@x.test"}, {"send_id": 5}, {"send_id": refused.upper()}, {}):
        queue.lpush("general", json.dumps(message(**bad)))
    queue.lpush("general", json.dumps(message(args=[refused])))
    queue.lpush("general", json.dumps(message(task="money.reconcile")))
    worker.wait_for('"error": "InvalidJob"', times=5)
    worker.wait_for("unregistered task")  # the last one in the queue
    assert "Refusing to deserialize" in worker.log or "ContentDisallowed" in worker.log
    assert not MARK.exists() and smtp.messages == [] and world.send_row(refused)["status"] == "queued"

    # Control: the same worker, the same kind of message, and it works. Twice does no harm.
    good = world.send(organization, world.invoice(organization))
    for _ in range(2):
        queue.lpush("general", json.dumps(message(send_id=good)))
    worker.wait_for('"invoice.sent"')
    worker.wait_for('"invoice.send_ignored"')
    assert len(smtp.messages) == 1 and world.send_row(good)["status"] == "sent"

    # A lost job is found by the sweep, which puts it back in the queue.
    world.sql("UPDATE invoice_sends SET next_attempt_at = now() WHERE public_id = %s", refused)
    client("beat").lpush("general", json.dumps(message(task="general.sweep_sends")))
    worker.wait_for('"invoice.sent"', times=2)
    assert "thief@x.test" not in str(smtp.messages)
    assert "no permissions" not in worker.log and "NOPERM" not in worker.log


def test_the_money_worker_compares_and_the_scheduler_can_ask_it(world, web, start):
    web.answer = lambda handler: answer_json(handler, {"payments": [], "hasMore": False})
    worker = start("money", environment("money", PAYMENT_PROVIDER_URL=web.origin, PAYMENT_PROVIDER_IS_MOCK="true", PAYMENT_PROVIDER_KEY="the-key"))
    scheduler = start("beat", environment("beat"))
    worker.wait_for("ready.")
    scheduler.wait_for("beat: Starting")
    # The scheduler's own app and Redis user publish it, as its clock would.
    subprocess.run([sys.executable, "-c", "from src.beat import app; app.send_task('money.reconcile', queue='money'); app.send_task('money.purge_events', queue='money')"],
                   env=environment("beat"), check=True, timeout=20)
    worker.wait_for('"reconciliation.finished"')
    worker.wait_for('"payment.events_purged"')
    assert len(world.sql("SELECT * FROM reconciliation_runs")) == 1
    for process in (worker, scheduler):
        assert "no permissions" not in process.log and "the-key" not in process.log


def test_celery_refuses_pickle_when_asked_by_name():
    """The setting itself, so a change to it fails here first."""
    from src.jobs import create_app
    conf = create_app("x", "redis://x", "x").conf
    assert conf.accept_content == ["json"] and conf.task_serializer == "json" and conf.worker_enable_remote_control is False
    assert conf.broker_transport_options["visibility_timeout"] > 2 * conf.task_time_limit


def test_redis_needs_a_password_and_each_user_reaches_its_own_queue_only():
    with pytest.raises(redis.AuthenticationError):
        redis.Redis(host="redis").ping()
    with pytest.raises(redis.AuthenticationError):
        client("api", "wrong").ping()
    allowed = {"api": {"general"}, "general": {"general"}, "money": {"money"}, "beat": {"general", "money"}}
    for user, queues in allowed.items():
        for queue in ("general", "money", "other"):
            push = lambda: client(user).lpush(queue, json.dumps(message(task="nothing")))
            if queue in queues:
                assert push() >= 1
            else:
                with pytest.raises(redis.exceptions.NoPermissionError):
                    push()
    for user, command in [
        ("api", ["BRPOP", "general", 1]), ("api", ["LLEN", "general"]), ("beat", ["RPOP", "money"]),
        ("general", ["HGET", "money.unacked", "x"]), ("money", ["HGET", "general.unacked", "x"]), ("general", ["BRPOP", "money", 1]),
        *[(user, command) for user in allowed for command in (["CONFIG", "GET", "*"], ["FLUSHALL"], ["KEYS", "*"], ["EVAL", "return 1", 0], ["PUBLISH", "x", "x"], ["ACL", "LIST"])],
    ]:
        with pytest.raises(redis.exceptions.NoPermissionError):
            client(user).execute_command(*command)


@pytest.mark.parametrize("name", ["general", "beat"])
def test_other_processes_refuse_to_start_with_the_providers_key(name):
    result = subprocess.run([sys.executable, "-c", f"import src.{name}"], env=environment(name, PAYMENT_PROVIDER_KEY="the-key"), capture_output=True, text=True)
    assert result.returncode != 0 and "belongs to worker-money only" in result.stderr and "the-key" not in result.stderr


def test_a_real_provider_must_be_https():
    from src import config
    env = {"PAYMENT_PROVIDER_URL": "http://mock:8080", "PAYMENT_PROVIDER_KEY": "x"}
    with pytest.raises(RuntimeError, match="https"):
        config.provider(env)
    assert config.provider(env | {"PAYMENT_PROVIDER_IS_MOCK": "true"})["is_mock"]
