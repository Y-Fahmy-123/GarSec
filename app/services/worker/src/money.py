"""worker-money: refunds and reconciliation. The only process
with the payment provider's key (SC-X.18)."""
from . import config
from .db.database import ReconciliationDatabase, RefundDatabase
from .http.safe_client import SafeClient
from .jobs import create_app, job
from .log import log
from .provider import Provider
from .reconciliation import reconcile as run_reconciliation
from .refunds import perform_refund

app = create_app("money", config.broker_url("duebird_money"), "money")
database = ReconciliationDatabase(config.database("duebird_recon"))
refund_database = RefundDatabase(config.database("duebird_recon"))
settings = config.provider()
provider = Provider(settings["url"], settings["key"], SafeClient([settings["url"]], internal=settings["is_mock"]))


@job(app, "money.refund", "refund_id")
def refund(refund_id):
    perform_refund(refund_database, provider, refund_id)


@job(app, "money.sweep_refunds")
def sweep_refunds():
    """Finds refunds that are new, whose job was lost, or that still have no answer. The
    API can't add to this queue, so every refund starts here."""
    for refund_id in refund_database.take_due_refunds(100):
        app.send_task("money.refund", kwargs={"refund_id": refund_id})


@job(app, "money.reconcile")
def reconcile():
    run_reconciliation(database, provider)


@job(app, "money.purge_events")
def purge_events():
    log("payment.events_purged", count=database.purge_events())
