"""The queries behind reports and exports (SC-RPT-1.2).

A saved report names columns and filters. Here each name is looked up in a fixed list, and
what goes into the query is what the list has for it: identifiers quoted by psycopg, and
values as bound parameters. No text from a definition becomes SQL, and a name that isn't on
the list stops the job. The API checked it when it was saved, but that can be months ago,
and the row may have been changed by other means since (T-WRK-20)."""
import re
from datetime import date

from psycopg.sql import SQL, Identifier, Placeholder

STATUSES = ("draft", "sent", "partially_paid", "paid", "void")
DATE = re.compile(r"\d{4}-\d{2}-\d{2}")


class InvalidDefinition(Exception):
    pass


def _column(table, name):
    return Identifier(table, name)


# Of issued invoices, the name is kept after the customer is deleted (SC-CUS-1.2).
_customer_name = SQL("coalesce({}, {})").format(_column("i", "customer_name"), _column("c", "name"))
_amount_due = SQL("CASE WHEN {} IN ('sent', 'partially_paid') THEN greatest(0, {} - {} - {}) ELSE 0 END").format(
    _column("i", "status"), _column("i", "total"), _column("i", "amount_paid"), _column("i", "amount_credited"))
_issue_date = SQL("({} AT TIME ZONE 'UTC')::date").format(_column("i", "issued_at"))

REPORT_COLUMNS = {
    "invoice_number": _column("i", "number"),
    "customer_name": _customer_name,
    "status": _column("i", "status"),
    "issue_date": _issue_date,
    "due_date": _column("i", "due_date"),
    "total": _column("i", "total"),
    "amount_paid": _column("i", "amount_paid"),
    "amount_due": _amount_due,
    "currency": _column("i", "currency"),
}

_invoices = SQL("FROM invoices AS i LEFT JOIN customers AS c ON c.organization_id = {} AND c.id = i.customer_id").format(Placeholder("organization"))
_customers = SQL("FROM customers AS c")
_payments = SQL("FROM payments AS p JOIN invoices AS i ON i.organization_id = {} AND i.id = p.invoice_id").format(Placeholder("organization"))
_refunded = SQL("(SELECT coalesce(sum(r.amount), 0) FROM refunds AS r WHERE r.organization_id = {} AND r.payment_id = p.id AND r.status = 'succeeded')").format(
    Placeholder("organization"))

# For each dataset: its main table, where the rows come from, and the columns.
EXPORTS = {
    "invoices": ("i", _invoices, {
        "id": _column("i", "public_id"), **{name: REPORT_COLUMNS[name] for name in ("invoice_number", "status", "customer_name")},
        "customer_tax_id": SQL("coalesce({}, {})").format(_column("i", "customer_tax_id"), _column("c", "tax_id")),
        "issue_date": _issue_date, "due_date": _column("i", "due_date"), "currency": _column("i", "currency"), "subtotal": _column("i", "subtotal"),
        "tax": _column("i", "tax"), "total": _column("i", "total"), "amount_paid": _column("i", "amount_paid"),
        "amount_credited": _column("i", "amount_credited"), "amount_due": _amount_due, "notes": _column("i", "notes"), "created_at": _column("i", "created_at")}),
    "customers": ("c", _customers, {
        "id": _column("c", "public_id"), "name": _column("c", "name"), "email": _column("c", "email"), "phone": _column("c", "phone"),
        "address": _column("c", "address"), "tax_id": _column("c", "tax_id"), "credit_balance": _column("c", "credit_balance"), "created_at": _column("c", "created_at")}),
    "payments": ("p", _payments, {
        "id": _column("p", "public_id"), "invoice_id": _column("i", "public_id"), "invoice_number": _column("i", "number"), "amount": _column("p", "amount"),
        "amount_refunded": _refunded, "currency": _column("p", "currency"), "status": _column("p", "status"), "created_at": _column("p", "created_at")}),
}

# Whole minor units in the database, and written as decimals.
MONEY = {"total", "amount_paid", "amount_due", "subtotal", "tax", "amount_credited", "credit_balance", "amount", "amount_refunded"}


def _date(value):
    if not isinstance(value, str) or not DATE.fullmatch(value):
        raise InvalidDefinition
    try:
        return date.fromisoformat(value)
    except ValueError:
        raise InvalidDefinition from None


def read_definition(definition):
    """The columns and filters of a saved report. The rules are ReportWrite's in the contract."""
    if not isinstance(definition, dict) or not set(definition) <= {"columns", "filters"}:
        raise InvalidDefinition
    columns, filters = definition.get("columns"), definition.get("filters", {})
    if not isinstance(columns, list) or not 1 <= len(columns) <= 20 or not all(isinstance(name, str) and name in REPORT_COLUMNS for name in columns):
        raise InvalidDefinition
    if len(set(columns)) != len(columns) or not isinstance(filters, dict) or not set(filters) <= {"status", "dueFrom", "dueTo"}:
        raise InvalidDefinition
    read = {name: _date(filters[name]) for name in ("dueFrom", "dueTo") if name in filters}
    if "status" in filters:
        if not isinstance(filters["status"], list) or not all(isinstance(status, str) and status in STATUSES for status in filters["status"]):
            raise InvalidDefinition
        read["status"] = filters["status"]
    return columns, read


def _select(table, source, columns, conditions):
    return SQL("SELECT {columns} {source} WHERE {conditions} ORDER BY {id}").format(
        columns=SQL(", ").join(SQL("{} AS {}").format(expression, Identifier(name)) for name, expression in columns.items()),
        source=source, id=_column(table, "id"),
        conditions=SQL(" AND ").join([SQL("{} = {}").format(_column(table, "organization_id"), Placeholder("organization")), *conditions]))


def report_query(columns, filters):
    """The query, and its values apart from the organization."""
    conditions, values = [], {}
    if filters.get("status"):  # an empty list is no filter
        conditions.append(SQL("i.status = ANY({})").format(Placeholder("status")))
        values["status"] = filters["status"]
    for name, condition in (("dueFrom", SQL("i.due_date >= {}")), ("dueTo", SQL("i.due_date <= {}"))):
        if name in filters:
            conditions.append(condition.format(Placeholder(name)))
            values[name] = filters[name]
    return _select("i", _invoices, {name: REPORT_COLUMNS[name] for name in columns}, conditions), values


def export_query(dataset, from_date, to_date):
    """Days are UTC, and both ends count."""
    table, source, columns = EXPORTS[dataset]
    created = _column(table, "created_at")
    conditions, values = [], {}
    if from_date:
        conditions.append(SQL("{} >= {}::date::timestamp AT TIME ZONE 'UTC'").format(created, Placeholder("from")))
        values["from"] = from_date
    if to_date:
        conditions.append(SQL("{} < ({}::date + 1)::timestamp AT TIME ZONE 'UTC'").format(created, Placeholder("to")))
        values["to"] = to_date
    return list(columns), _select(table, source, columns, conditions), values
