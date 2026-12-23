import os, time, uuid, urllib.request
from celery import Celery
from pydantic import BaseModel, ConfigDict

app = Celery("app", broker=os.environ["BROKER"], backend=os.environ["BROKER"])
app.conf.update(
    task_serializer="json", result_serializer="json",
    worker_enable_remote_control=False,   # nobody can stop workers or cancel jobs through Redis
    accept_content=os.environ["ACCEPT"].split(","),
    result_accept_content=["json"],
    task_acks_late=True, task_reject_on_worker_lost=True, worker_prefetch_multiplier=1,
    # Short so the test finishes. See the result page for what production needs.
    broker_transport_options={"visibility_timeout": 8, "priority_steps": [0]}, visibility_timeout=8,
)

class RefundJob(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    refund_id: str

def call(path, key=None):
    r = urllib.request.Request("http://provider:8000" + path, method="POST")
    if key: r.add_header("Idempotency-Key", key)
    return urllib.request.urlopen(r, timeout=5).read().decode()

@app.task(name="echo")
def echo(text): return f"python got: {text}"

@app.task(name="flaky", bind=True, max_retries=3)
def flaky(self):
    if self.request.retries < 2:
        raise self.retry(countdown=1)
    return f"succeeded after {self.request.retries} retries"

@app.task(name="count")
def count(name): return call(f"/count/{name}")

@app.task(name="refund")
def refund(**kwargs):
    job = RefundJob.model_validate(kwargs)
    uuid.UUID(job.refund_id)
    safe = os.environ["USE_KEY"] == "1"
    call("/refund/safe" if safe else "/refund/unsafe", job.refund_id if safe else None)
    time.sleep(6)                       # the window in which we kill the worker
    return "refund recorded"
