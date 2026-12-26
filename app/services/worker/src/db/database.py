"""The worker's way into PostgreSQL (ADR-002). As in the API, repositories exist
only inside an organization, every statement names organization_id, and row-level
security is the second layer."""
from contextlib import contextmanager

import psycopg
from psycopg.rows import dict_row

STALE = "interval '10 minutes'"  # longer than any job may run


def connect(settings, **options):
    return psycopg.connect(**settings, row_factory=dict_row, connect_timeout=3, options="-c statement_timeout=30000", **options)


class Database:
    """For worker-general, as duebird_worker."""

    def __init__(self, settings):
        self._settings = settings

    @contextmanager
    def _transaction(self):
        with connect(self._settings) as connection:  # commits, or rolls back on an error
            yield connection

    def organization_of_send(self, send_id):
        with self._transaction() as connection:
            return connection.execute("SELECT resolve_invoice_send(%s) AS id", [send_id]).fetchone()["id"]

    def take_due_sends(self, at_most):
        with self._transaction() as connection:
            return [str(row["id"]) for row in connection.execute("SELECT take_due_invoice_sends(%s) AS id", [at_most])]

    @contextmanager
    def organization(self, organization_id):
        with self._transaction() as connection:
            connection.execute("SELECT set_config('app.current_org', %s, true)", [str(organization_id)])
            yield Sends(connection, organization_id)


class Sends:
    def __init__(self, connection, organization_id):
        self._connection = connection
        self._organization_id = organization_id

    def _run(self, text, **values):
        return self._connection.execute(text, {"organization": self._organization_id, **values})

    def lock(self, send_id):
        """The send and its invoice, or None. The invoice is locked first, like
        everywhere else."""
        invoice = self._run(
            """SELECT i.id, i.number, i.status, i.currency, i.total - i.amount_paid - i.amount_credited AS due, i.due_date
                 FROM invoices i WHERE i.organization_id = %(organization)s AND i.id = (
                   SELECT s.invoice_id FROM invoice_sends s WHERE s.organization_id = %(organization)s AND s.public_id = %(send)s)
                 FOR UPDATE""", send=send_id).fetchone()
        send = self._run(
            f"""SELECT id, status, recipient, attempts, coalesce(claimed_at < now() - {STALE}, false) AS is_stale
                  FROM invoice_sends WHERE organization_id = %(organization)s AND public_id = %(send)s FOR UPDATE""", send=send_id).fetchone()
        return (invoice, send) if invoice and send else None

    def organization_name(self):
        # nosemgrep: sql-without-organization -- this table's own ID is the organization
        return self._run("SELECT name FROM organizations WHERE id = %(organization)s").fetchone()["name"]

    def claim(self, send, invoice, token_hash, report_token_hash):
        self._run(
            f"""UPDATE invoice_sends SET status = 'sending', claimed_at = now(), attempts = attempts + 1, next_attempt_at = now() + {STALE} * 1.1
                 WHERE organization_id = %(organization)s AND id = %(send)s""", send=send["id"])
        self._run(
            """INSERT INTO pay_links (organization_id, invoice_id, send_id, token_hash, report_token_hash)
               VALUES (%(organization)s, %(invoice)s, %(send)s, %(token)s, %(report)s)""",
            invoice=invoice["id"], send=send["id"], token=token_hash, report=report_token_hash)

    def issue(self, send, invoice, uncertain=False):
        """The email is out, or may be: the invoice counts as sent from now on."""
        self._end(send, "sent", uncertain)
        self._run(
            """UPDATE invoices SET status = 'sent', issued_at = now(), updated_at = now()
                WHERE organization_id = %(organization)s AND id = %(invoice)s AND status = 'draft'""", invoice=invoice["id"])

    def cancel(self, send):
        self._end(send, "cancelled")

    def give_up(self, send):
        self._remove_link(send)
        self._end(send, "failed")

    def try_later(self, send, minutes):
        self._remove_link(send)
        self._run(
            """UPDATE invoice_sends SET status = 'queued', next_attempt_at = now() + make_interval(mins => %(minutes)s)
                WHERE organization_id = %(organization)s AND id = %(send)s""", send=send["id"], minutes=minutes)

    def _end(self, send, status, uncertain=False):
        self._run(
            """UPDATE invoice_sends SET status = %(status)s, uncertain = %(uncertain)s, finished_at = now()
                WHERE organization_id = %(organization)s AND id = %(send)s""", send=send["id"], status=status, uncertain=uncertain)

    def _remove_link(self, send):
        self._run("DELETE FROM pay_links WHERE organization_id = %(organization)s AND send_id = %(send)s", send=send["id"])


class ReconciliationDatabase:
    """For worker-money, as duebird_recon: reads every organization's payments and
    nothing else about them (ADR-002)."""

    def __init__(self, settings):
        self._settings = settings

    @contextmanager
    def run_of_today(self):
        """Yields a Run, or None if today's comparison is done or under way."""
        with connect(self._settings) as connection:
            # Held until the transaction ends, so two copies of the job take one turn.
            mine = connection.execute("SELECT pg_try_advisory_xact_lock(7301002) AS mine").fetchone()["mine"]
            # nosemgrep: sql-without-organization -- reconciliation's own table, for the whole platform
            done = connection.execute("SELECT 1 FROM reconciliation_runs WHERE run_date = (now() AT TIME ZONE 'UTC')::date").fetchone()
            yield Run(connection) if mine and not done else None

    def purge_events(self):
        """The policy allows this for events older than 13 months only."""
        with connect(self._settings) as connection:
            # nosemgrep: sql-without-organization -- provider_events has no single owner (ADR-002)
            return connection.execute("DELETE FROM provider_events WHERE received_at < now() - interval '13 months'").rowcount


class Run:
    def __init__(self, connection):
        self._connection = connection

    def payments(self):
        # nosemgrep: sql-without-organization -- reconciliation compares every organization's payments (ADR-002)
        return self._connection.execute("SELECT public_id, provider_payment_id, amount, currency, status, created_at FROM payments").fetchall()

    def finish(self, compared, findings):
        run = self._connection.execute(
            # nosemgrep: sql-without-organization -- reconciliation's own table, for the whole platform
            """INSERT INTO reconciliation_runs (run_date, started_at, finished_at, compared)
               VALUES ((now() AT TIME ZONE 'UTC')::date, now(), clock_timestamp(), %s) RETURNING id""", [compared]).fetchone()
        for finding in findings:
            self._connection.execute(
                # nosemgrep: sql-without-organization -- reconciliation's own table, for the whole platform
                """INSERT INTO reconciliation_findings (run_id, kind, provider_payment_id, payment_public_id, ours, theirs)
                   VALUES (%(run)s, %(kind)s, %(provider_payment_id)s, %(payment_id)s, %(ours)s, %(theirs)s)""", {"run": run["id"], **finding})
