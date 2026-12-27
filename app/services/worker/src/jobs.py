"""How every process speaks Celery (ADR-004), and how every job starts.

A job carries IDs and nothing else, and has no authority: it names a row, and the
worker acts on what the row says now (SC-X.10, SC-X.14)."""
import re

from celery import Celery
from kombu import Exchange, Queue

from .log import log

UUID = re.compile(r"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}")
HARD_LIMIT_SECONDS = 5 * 60


class InvalidJob(Exception):
    pass


class JobFailed(Exception):
    """Carries only the kind of error. The original can quote customer data, and
    Celery writes what it gets to the log (T-WRK-10)."""


def create_app(name, url, *queues):
    app = Celery(name, broker=url, set_as_current=False)
    app.conf.update(
        task_serializer="json", accept_content=["json"], result_accept_content=["json"], event_serializer="json",
        # Nobody can stop workers or cancel jobs through Redis (spike 2).
        worker_enable_remote_control=False, worker_send_task_events=False, task_send_sent_event=False,
        # Nothing reads results, so none are stored.
        task_ignore_result=True, task_store_errors_even_if_ignored=False,
        # A job whose worker dies is handed out again. It can't be while it still
        # runs: the hard limit is well below the visibility timeout.
        task_acks_late=True, task_reject_on_worker_lost=True, worker_prefetch_multiplier=1,
        task_time_limit=HARD_LIMIT_SECONDS, task_soft_time_limit=HARD_LIMIT_SECONDS - 30,
        broker_transport_options={
            "visibility_timeout": 15 * 60, "priority_steps": [0],
            # Each process keeps its unfinished jobs under its own name, so its
            # Redis user needs no access to anyone else's (SC-X.18).
            "unacked_key": f"{name}.unacked", "unacked_index_key": f"{name}.unacked_index", "unacked_mutex_key": f"{name}.unacked_mutex",
        },
        broker_connection_retry_on_startup=True,
        task_queues=[Queue(queue, Exchange(queue), routing_key=queue) for queue in queues],
        task_default_queue=queues[0], task_default_exchange=queues[0], task_default_routing_key=queues[0], task_create_missing_queues=False,
        worker_hijack_root_logger=True, worker_redirect_stdouts=False,
        timezone="UTC", enable_utc=True,
    )
    return app


def check_ids(names, args, kwargs):
    valid = not args and set(kwargs) == set(names) and all(
        isinstance(value, str) and UUID.fullmatch(value) for value in kwargs.values())
    if not valid:
        raise InvalidJob


def job(app, name, *ids):
    """Registers a job that takes exactly these IDs."""
    def register(work):
        @app.task(name=name, max_retries=0)
        def run(*args, **kwargs):
            try:
                check_ids(ids, args, kwargs)
                work(**kwargs)
            except Exception as error:
                log("job.failed", job=name, error=type(error).__name__)
                raise JobFailed(type(error).__name__) from None
        return run
    return register
