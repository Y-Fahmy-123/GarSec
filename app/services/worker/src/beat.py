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
    "sweep-reminders": {"task": "general.sweep_reminders", "schedule": 60, "options": {"queue": "general", "expires": 60}},
    "sweep-reports": {"task": "general.sweep_reports", "schedule": 60, "options": {"queue": "general", "expires": 60}},
    "sweep-exports": {"task": "general.sweep_exports", "schedule": 60, "options": {"queue": "general", "expires": 60}},
    # At night, UTC. Asked again and again, so an outage is made up for; each report runs once.
    "plan-reports": {"task": "general.plan_reports", "schedule": crontab(minute="*/10", hour="1-4"), "options": {"queue": "general", "expires": 600}},
    # In working hours, UTC: nobody wants a text message about money at night.
    "plan-reminders": {"task": "general.plan_reminders", "schedule": crontab(minute="*/10", hour="8-16"), "options": {"queue": "general", "expires": 600}},
    # How long an event waits at most before its first delivery, on a quiet day.
    "sweep-webhooks": {"task": "general.sweep_webhooks", "schedule": 15, "options": {"queue": "general", "expires": 15}},
    # The API can't start a money job, so this is how long a refund waits at most.
    "sweep-refunds": {"task": "money.sweep_refunds", "schedule": 15, "options": {"queue": "money", "expires": 15}},
    # Asked every hour, done once a day. So an hour in which the scheduler, the
    # worker or the provider was down is made up for in the next one.
    "reconcile": {"task": "money.reconcile", "schedule": crontab(minute=5), "options": {"queue": "money", "expires": 3600}},
    "purge-events": {"task": "money.purge_events", "schedule": crontab(hour=4, minute=30), "options": {"queue": "money", "expires": 3600}},
}
