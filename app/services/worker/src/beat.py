"""The scheduler. It can only add these jobs to the two queues; it reads nothing.
Two schedulers at once do no harm, because every job is safe to run twice."""
from celery.schedules import crontab

from . import config
from .jobs import create_app

config.refuse_provider_key()
app = create_app("beat", config.broker_url("duebird_beat"), "general", "money")
app.conf.beat_schedule = {
    # A job that waited this long is useless: the next one is already there.
    "sweep-sends": {"task": "general.sweep_sends", "schedule": 60, "options": {"queue": "general", "expires": 60}},
    "sweep-pdfs": {"task": "general.sweep_pdfs", "schedule": 60, "options": {"queue": "general", "expires": 60}},
    # Asked every hour, done once a day. So an hour in which the scheduler, the
    # worker or the provider was down is made up for in the next one.
    "reconcile": {"task": "money.reconcile", "schedule": crontab(minute=5), "options": {"queue": "money", "expires": 3600}},
    "purge-events": {"task": "money.purge_events", "schedule": crontab(hour=4, minute=30), "options": {"queue": "money", "expires": 3600}},
}
