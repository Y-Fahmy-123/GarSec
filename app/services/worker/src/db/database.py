"""The worker's way into PostgreSQL (ADR-002). As in the API, repositories exist
only inside an organization, every statement names organization_id, and row-level
security is the second layer."""
from contextlib import contextmanager

import psycopg
from psycopg.rows import dict_row

STALE = "interval '10 minutes'"  # longer than any job may run


def connect(settings, **options):
    return psycopg.connect(**settings, row_factory=dict_row, connect_timeout=3, options="-c statement_timeout=30000", **options)


class TenantDatabase:
    """One transaction at a time, each inside one organization."""

    def __init__(self, settings):
        self._settings = settings

    @contextmanager
    def _transaction(self):
        with connect(self._settings) as connection:  # commits, or rolls back on an error
            yield connection

    @contextmanager
    def _inside(self, organization_id, repository):
        with self._transaction() as connection:
            connection.execute("SELECT set_config('app.current_org', %s, true)", [str(organization_id)])
            yield repository(connection, organization_id)


class Database(TenantDatabase):
    """For worker-general, as duebird_worker."""

    def organization_of_send(self, send_id):
        with self._transaction() as connection:
            return connection.execute("SELECT resolve_invoice_send(%s) AS id", [send_id]).fetchone()["id"]

    def take_due_sends(self, at_most):
        with self._transaction() as connection:
            return [str(row["id"]) for row in connection.execute("SELECT take_due_invoice_sends(%s) AS id", [at_most])]

    def organization_of_pdf(self, pdf_id):
        with self._transaction() as connection:
            return connection.execute("SELECT resolve_invoice_pdf(%s) AS id", [pdf_id]).fetchone()["id"]

    def take_due_pdfs(self, at_most):
        with self._transaction() as connection:
            return [str(row["id"]) for row in connection.execute("SELECT take_due_invoice_pdfs(%s) AS id", [at_most])]

    def organization(self, organization_id):
        return self._inside(organization_id, Sends)

    def pdfs(self, organization_id):
        return self._inside(organization_id, Pdfs)


class RefundDatabase(TenantDatabase):
    """For worker-money, as duebird_recon."""

    def organization_of_refund(self, refund_id):
        with self._transaction() as connection:
            return connection.execute("SELECT resolve_refund(%s) AS id", [refund_id]).fetchone()["id"]

    def take_due_refunds(self, at_most):
        with self._transaction() as connection:
            return [str(row["id"]) for row in connection.execute("SELECT take_due_refunds(%s) AS id", [at_most])]

    def organization(self, organization_id):
        return self._inside(organization_id, Refunds)


class Repository:
    def __init__(self, connection, organization_id):
        self._connection = connection
        self._organization_id = organization_id

    def _run(self, text, **values):
        return self._connection.execute(text, {"organization": self._organization_id, **values})


class Sends(Repository):

    def lock(self, send_id):
        """The send and its invoice, or None. The invoice is locked first, like
        everywhere else."""
        invoice = self._run(
            """SELECT i.id, i.number, i.status, i.currency, i.subtotal,
                      i.total - i.amount_paid - i.amount_credited AS due, i.due_date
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

    def apply_tax(self, invoice, tax):
        """Only while it's a draft; the database holds the worker to that too."""
        self._run(
            """UPDATE invoices SET tax = %(tax)s, total = subtotal + %(tax)s, tax_rate = %(rate)s, updated_at = now(),
                      tax_jurisdiction_code = %(code)s, tax_jurisdiction = %(name)s
                WHERE organization_id = %(organization)s AND id = %(invoice)s AND status = 'draft'""",
            invoice=invoice["id"], tax=tax.amount, rate=tax.rate, code=tax.jurisdiction_code, name=tax.jurisdiction)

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

    def give_up(self, send, error):
        self._remove_link(send)
        self._end(send, "failed", error=error)

    def try_later(self, send, minutes):
        self._remove_link(send)
        self._run(
            """UPDATE invoice_sends SET status = 'queued', next_attempt_at = now() + make_interval(mins => %(minutes)s)
                WHERE organization_id = %(organization)s AND id = %(send)s""", send=send["id"], minutes=minutes)

    def count_attempt(self, send):
        """For an attempt that ended before `claim`, which counts the others."""
        self._run("UPDATE invoice_sends SET attempts = attempts + 1 WHERE organization_id = %(organization)s AND id = %(send)s", send=send["id"])

    def _end(self, send, status, uncertain=False, error=None):
        self._run(
            """UPDATE invoice_sends SET status = %(status)s, uncertain = %(uncertain)s, error = %(error)s, finished_at = now()
                WHERE organization_id = %(organization)s AND id = %(send)s""", send=send["id"], status=status, uncertain=uncertain, error=error)

    def _remove_link(self, send):
        self._run("DELETE FROM pay_links WHERE organization_id = %(organization)s AND send_id = %(send)s", send=send["id"])


class Pdfs(Repository):
    def queued(self, pdf_id):
        """The request, or None if it's done, failed or not this organization's."""
        return self._run(
            """SELECT id, public_id, invoice_id, attempts FROM invoice_pdfs
                WHERE organization_id = %(organization)s AND public_id = %(pdf)s AND status = 'queued' FOR UPDATE""", pdf=pdf_id).fetchone()

    def content(self, invoice_id):
        """All that an invoice shows. None if it isn't issued, or is void."""
        invoice = self._run(
            """SELECT i.number, i.currency, i.subtotal, i.tax, i.total, i.due_date, i.issued_at, i.notes, i.tax_rate, i.tax_jurisdiction,
                      coalesce(i.customer_name, c.name) AS customer_name, coalesce(i.customer_tax_id, c.tax_id) AS customer_tax_id
                 FROM invoices i LEFT JOIN customers c ON c.organization_id = %(organization)s AND c.id = i.customer_id
                WHERE i.organization_id = %(organization)s AND i.id = %(invoice)s AND i.status IN ('sent', 'partially_paid', 'paid')""",
            invoice=invoice_id).fetchone()
        if not invoice:
            return None
        lines = self._run(
            """SELECT description, quantity, unit_amount FROM invoice_line_items
                WHERE organization_id = %(organization)s AND invoice_id = %(invoice)s ORDER BY position""", invoice=invoice_id).fetchall()
        # nosemgrep: sql-without-organization -- this table's own ID is the organization
        seller = self._run("SELECT public_id, name, logo_id, logo_type FROM organizations WHERE id = %(organization)s").fetchone()
        return {"invoice": invoice, "lines": lines, "seller": seller}

    def finish(self, pdf, status):
        self._run(
            """UPDATE invoice_pdfs SET status = %(status)s, finished_at = now()
                WHERE organization_id = %(organization)s AND id = %(pdf)s AND status = 'queued'""", pdf=pdf["id"], status=status)

    def try_later(self, pdf, minutes):
        self._run(
            """UPDATE invoice_pdfs SET attempts = attempts + 1, next_attempt_at = now() + make_interval(mins => %(minutes)s)
                WHERE organization_id = %(organization)s AND id = %(pdf)s AND status = 'queued'""", pdf=pdf["id"], minutes=minutes)


class Refunds(Repository):
    def start(self, refund_id):
        """What to refund, or None if that's settled or not this organization's. Counts
        the attempt, and says when to look again if this one gets no answer."""
        refund = self._run(
            """SELECT id, payment_id, amount, attempts FROM refunds
                WHERE organization_id = %(organization)s AND public_id = %(refund)s AND status = 'pending' FOR UPDATE""", refund=refund_id).fetchone()
        if not refund:
            return None
        self._run(
            """UPDATE refunds SET attempts = attempts + 1, next_attempt_at = now() + make_interval(mins => %(minutes)s)
                WHERE organization_id = %(organization)s AND id = %(refund)s""", refund=refund["id"], minutes=min(2 ** min(refund["attempts"] + 1, 10), 60))
        payment = self._run(
            "SELECT provider_payment_id, currency FROM payments WHERE organization_id = %(organization)s AND id = %(payment)s", payment=refund["payment_id"]).fetchone()
        return {"amount": refund["amount"], "attempts": refund["attempts"], **payment}

    def settle(self, refund_id, status, provider_refund_id):
        """Also sets the payment's state. The function works in this transaction's
        organization, on a pending refund only."""
        return self._run("SELECT settle_refund(%(refund)s, %(status)s, %(provider_id)s) AS done",
                         refund=refund_id, status=status, provider_id=provider_refund_id).fetchone()["done"]


class ReconciliationDatabase:
    """For worker-money, as duebird_recon: reads every organization's payments and
    refunds, and nothing else about them (ADR-002)."""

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
        """`refunded` is done, and `refunding` was asked for and may be done."""
        return self._connection.execute(
            """SELECT p.public_id, p.provider_payment_id, p.amount, p.currency, p.status, p.created_at,
                      coalesce(sum(r.amount) FILTER (WHERE r.status = 'succeeded'), 0)::bigint AS refunded,
                      coalesce(sum(r.amount) FILTER (WHERE r.status = 'pending'), 0)::bigint AS refunding
                 FROM payments p LEFT JOIN refunds r ON r.organization_id = p.organization_id AND r.payment_id = p.id
                GROUP BY p.id""").fetchall()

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
