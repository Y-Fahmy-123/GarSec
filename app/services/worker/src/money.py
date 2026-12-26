"""worker-money: reconciliation, and refunds once they exist (E7). The only process
with the payment provider's key (SC-X.18)."""
from . import config
from .db.database import ReconciliationDatabase
from .http.safe_client import SafeClient
from .jobs import create_app, job
from .log import log
from .provider import Provider
from .reconciliation import reconcile as run_reconciliation

app = create_app("money", config.broker_url("duebird_money"), "money")
database = ReconciliationDatabase(config.database("duebird_recon"))
settings = config.provider()
provider = Provider(settings["url"], settings["key"], SafeClient([settings["url"]], internal=settings["is_mock"]))


@job(app, "money.reconcile")
def reconcile():
    run_reconciliation(database, provider)


@job(app, "money.purge_events")
def purge_events():
    log("payment.events_purged", count=database.purge_events())
