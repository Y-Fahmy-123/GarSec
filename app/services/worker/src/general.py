"""worker-general: everything that needs no payment key."""
from . import config, sending
from .db.database import Database
from .jobs import create_app, job
from .mail import Mailer

config.refuse_provider_key()
app = create_app("general", config.broker_url("duebird_general"), "general")
database = Database(config.database("duebird_worker"))
mailer = Mailer(config.required("SMTP_HOST"), int(config.required("SMTP_PORT")), config.required("SMTP_FROM"))
pay_url = config.required("PAY_URL").rstrip("/")


@job(app, "general.send_invoice", "send_id")
def send_invoice(send_id):
    sending.send_invoice(database, mailer, pay_url, send_id)


@job(app, "general.sweep_sends")
def sweep_sends():
    """Finds sends whose job was lost, whose retry is due, or whose worker died."""
    for send_id in database.take_due_sends(100):
        app.send_task("general.send_invoice", kwargs={"send_id": send_id})
