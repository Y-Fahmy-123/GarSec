"""worker-general: everything that needs no payment key."""
from . import config, rendering, sending
from .db.database import Database
from .files import FileStore
from .http.safe_client import SafeClient
from .jobs import create_app, job
from .mail import Mailer
from .rendering import Renderer
from .tax import TaxProvider

config.refuse_provider_key()
app = create_app("general", config.broker_url("duebird_general"), "general")
database = Database(config.database("duebird_worker"))
mailer = Mailer(config.required("SMTP_HOST"), int(config.required("SMTP_PORT")), config.required("SMTP_FROM"))
pay_url = config.required("PAY_URL").rstrip("/")
tax_settings = config.vendor("TAX_PROVIDER")
tax_provider = TaxProvider(tax_settings["url"], tax_settings["key"], SafeClient(
    [tax_settings["url"]], internal=tax_settings["is_mock"], total_seconds=3))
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
