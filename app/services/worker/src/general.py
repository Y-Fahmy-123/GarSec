"""worker-general: everything that needs no payment key."""
from . import config, reminders, rendering, reports, sending, webhooks
from .db.database import Database
from .files import FileStore
from .http.safe_client import SafeClient
from .jobs import create_app, job
from .mail import Mailer
from .rendering import Renderer
from .sms import SmsProvider
from .tax import TaxProvider

config.refuse_provider_key()
app = create_app("general", config.broker_url("duebird_general"), "general")
database = Database(config.database("duebird_worker"))
mailer = Mailer(config.required("SMTP_HOST"), int(config.required("SMTP_PORT")), config.required("SMTP_FROM"))
pay_url = config.required("PAY_URL").rstrip("/")
tax_settings = config.vendor("TAX_PROVIDER")
tax_provider = TaxProvider(tax_settings["url"], tax_settings["key"], SafeClient(
    [tax_settings["url"]], internal=tax_settings["is_mock"], total_seconds=3))
sms_settings = config.vendor("SMS_PROVIDER")
sms_provider = SmsProvider(sms_settings["url"], sms_settings["key"], SafeClient([sms_settings["url"]], internal=sms_settings["is_mock"]))
webhook_signing_key = config.webhook_signing_key()
files = FileStore(**config.files())
renderer = Renderer(config.required("RENDERER_URL"))


@job(app, "general.send_invoice", "send_id")
def send_invoice(send_id):
    sending.send_invoice(database, mailer, pay_url, tax_provider, send_id)


@job(app, "general.sweep_sends")
def sweep_sends():
    """Finds sends whose job was lost, whose retry is due, or whose worker died."""
    for send_id in database.take_due_sends(100):
        app.send_task("general.send_invoice", kwargs={"send_id": send_id})


@job(app, "general.render_pdf", "pdf_id")
def render_pdf(pdf_id):
    rendering.render_pdf(database, files, renderer, pdf_id)


@job(app, "general.sweep_pdfs")
def sweep_pdfs():
    for pdf_id in database.take_due_pdfs(100):
        app.send_task("general.render_pdf", kwargs={"pdf_id": pdf_id})


@job(app, "general.send_reminder", "message_id")
def send_reminder(message_id):
    reminders.send_reminder(database, mailer, sms_provider, pay_url, message_id)


@job(app, "general.sweep_reminders")
def sweep_reminders():
    for message_id in database.take_due_reminder_messages(100):
        app.send_task("general.send_reminder", kwargs={"message_id": message_id})


@job(app, "general.plan_reminders")
def plan_reminders():
    """Finds the invoices that their organization's schedule wants a reminder for today."""
    for message_id in reminders.plan_reminders(database):
        app.send_task("general.send_reminder", kwargs={"message_id": message_id})


@job(app, "general.deliver_webhook", "delivery_id")
def deliver_webhook(delivery_id):
    webhooks.deliver_webhook(database, webhook_signing_key, delivery_id)


@job(app, "general.sweep_webhooks")
def sweep_webhooks():
    """Every delivery starts here: new ones, those whose next attempt is due, and those
    whose job was lost."""
    for delivery_id in database.take_due_webhook_deliveries(100):
        app.send_task("general.deliver_webhook", kwargs={"delivery_id": delivery_id})


@job(app, "general.run_report", "run_id")
def run_report(run_id):
    reports.run_report(database, files, run_id)


@job(app, "general.sweep_reports")
def sweep_reports():
    for run_id in database.take_due_report_runs(100):
        app.send_task("general.run_report", kwargs={"run_id": run_id})


@job(app, "general.plan_reports")
def plan_reports():
    """Every saved report runs once a night."""
    for run_id in database.plan_report_runs(500):
        app.send_task("general.run_report", kwargs={"run_id": run_id})


@job(app, "general.run_export", "export_id")
def run_export(export_id):
    reports.run_export(database, files, export_id)


@job(app, "general.sweep_exports")
def sweep_exports():
    for export_id in database.take_due_exports(100):
        app.send_task("general.run_export", kwargs={"export_id": export_id})
