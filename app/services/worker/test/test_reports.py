"""TC-RPT-1.2, TC-RPT-1.3 and TC-API-3.1, TC-X.13 and TC-X.14 for reports and exports, with a
real PostgreSQL and file store (T-WRK-11, 20, 21, 29, AB-46, 47, 50)."""
import csv
import io
import json
import threading
import uuid
from datetime import date

import psycopg
import pytest

from src.csv_files import FileTooLarge, cell, to_csv
from src.db.table_queries import EXPORTS, REPORT_COLUMNS, InvalidDefinition, read_definition, report_query
from src.files import FileStore
from src.http.safe_client import OutboundError
from src.reports import run_export, run_report

from .conftest import settings

ALL = list(REPORT_COLUMNS)


def read(kind, organization, row_id):
    """As the API's account, which is the one that signs download links."""
    content = FileStore("http://files:9000", "duebird", "duebird-api", "api-password")._request("GET", kind, organization["public_id"], row_id)
    return list(csv.DictReader(io.StringIO(content.decode("utf-8-sig"), newline="")))


@pytest.fixture
def organizations(world):
    """Two organizations with similar invoices, so that a leak is easy to notice."""
    made = []
    for name in ("Nile Design", "Delta Foods"):
        organization = world.organization(name)
        organization["public_id"] = str(world.sql("SELECT public_id FROM organizations WHERE id = %s", organization["id"])[0]["public_id"])
        customer = world.sql("""INSERT INTO customers (organization_id, name, email, phone, address, tax_id) VALUES (%s, %s, %s, '+201234567890', '1 Nile St', 'EG-1')
                                RETURNING *""", organization["id"], f"Customer of {name}", f"c@{organization['id']}.test")[0]
        for status, total, paid in (("sent", 2500, 0), ("partially_paid", 1000, 400), ("paid", 700, 700), ("draft", 100, 0)):
            invoice = world.invoice(organization, total, status)
            world.sql("UPDATE invoices SET customer_id = %s, amount_paid = %s WHERE id = %s", customer["id"], paid, invoice["id"])
            if paid:
                world.sql("INSERT INTO payments (organization_id, invoice_id, amount, currency, status) VALUES (%s, %s, %s, 'USD', 'succeeded')", organization["id"], invoice["id"], paid)
        made.append({**organization, "customer": customer})
    return made


@pytest.fixture
def report(world):
    def report(organization, definition):
        row = world.sql("INSERT INTO reports (organization_id, name, definition, created_by) VALUES (%s, 'R', %s, %s) RETURNING id, public_id",
                        organization["id"], json.dumps(definition), organization["user"])[0]
        run = world.sql("INSERT INTO report_runs (organization_id, report_id) VALUES (%s, %s) RETURNING public_id", organization["id"], row["id"])[0]
        return str(run["public_id"])
    return report


@pytest.fixture
def export(world):
    def export(organization, dataset, from_date=None, to_date=None):
        return str(world.sql("INSERT INTO exports (organization_id, dataset, from_date, to_date, requested_by) VALUES (%s, %s, %s, %s, %s) RETURNING public_id",
                             organization["id"], dataset, from_date, to_date, organization["user"])[0]["public_id"])
    return export


def row(world, table, row_id):
    return world.sql(f"SELECT status, attempts FROM {table} WHERE public_id = %s", row_id)[0]


# --- Reports ---

def test_a_report_holds_its_columns_and_only_its_own_organizations_rows(world, database, files, organizations, report):
    mine, _ = organizations
    run = report(mine, {"columns": ALL})
    run_report(database, files, run)
    assert row(world, "report_runs", run) == {"status": "done", "attempts": 1}
    lines = read("reports", mine, run)
    assert list(lines[0]) == ALL
    assert {line["customer_name"] for line in lines} == {"Customer of Nile Design"}
    assert [(line["status"], line["total"], line["amount_paid"], line["amount_due"]) for line in lines] == [
        ("sent", "25.00", "0.00", "25.00"), ("partially_paid", "10.00", "4.00", "6.00"), ("paid", "7.00", "7.00", "0.00"), ("draft", "1.00", "0.00", "0.00")]
    assert lines[0]["due_date"] == "2027-01-31" and lines[0]["issue_date"] and lines[3]["issue_date"] == "" and lines[0]["currency"] == "USD"


@pytest.mark.parametrize("filters, expected", [
    ({"status": ["sent", "paid"]}, ["sent", "paid"]), ({"status": []}, ["sent", "partially_paid", "paid", "draft"]), ({}, ["sent", "partially_paid", "paid", "draft"]),
    ({"dueFrom": "2027-01-31", "dueTo": "2027-01-31", "status": ["draft"]}, ["draft"]), ({"dueFrom": "2027-02-01"}, []), ({"dueTo": "2027-01-30"}, []),
])
def test_filters_select(database, files, organizations, report, filters, expected):
    run = report(organizations[0], {"columns": ["status"], "filters": filters})
    run_report(database, files, run)
    assert [line["status"] for line in read("reports", organizations[0], run)] == expected


HOSTILE = [
    {"columns": ["number FROM users --"]}, {"columns": ['status" FROM pg_shadow --']}, {"columns": ["status", "password"]}, {"columns": ["i.number"]}, {"columns": ["STATUS"]},
    {"columns": []}, {"columns": ["status", "status"]}, {"columns": "status"}, {"columns": [["status"]]}, {"columns": [None]}, {"columns": {"status": 1}}, {}, [], "x",
    {"columns": ["status"], "filters": {"status": ["sent' OR '1'='1"]}}, {"columns": ["status"], "filters": {"status": "sent"}}, {"columns": ["status"], "filters": {"status": [1]}},
    {"columns": ["status"], "filters": {"dueFrom": "2027-01-01'; DROP TABLE invoices; --"}}, {"columns": ["status"], "filters": {"dueFrom": "20270101"}},
    {"columns": ["status"], "filters": {"dueTo": "2027-02-30"}}, {"columns": ["status"], "filters": {"dueTo": 5}}, {"columns": ["status"], "filters": []}, {"columns": ["status"], "filters": None},
    {"columns": ["status"], "filters": {"organization_id": 2}}, {"columns": ["status"], "organization": 2}, {"columns": ["status"], "where": "true"},
]


@pytest.mark.parametrize("definition", HOSTILE, ids=repr)
def test_a_hostile_definition_is_refused_before_there_is_a_query(definition):
    with pytest.raises(InvalidDefinition):
        read_definition(definition)


def test_a_hostile_definition_in_the_database_stops_the_job(world, database, files, organizations, report, logs):
    """As if it had been written past the API (T-WRK-20)."""
    runs = [report(organizations[0], definition) for definition in HOSTILE if isinstance(definition, dict)]
    for run in runs:
        run_report(database, files, run)
        assert row(world, "report_runs", run)["status"] == "failed"
        with pytest.raises(OutboundError, match="403"):
            read("reports", organizations[0], run)
    failures = [entry for entry in logs() if entry["event"] == "report.failed"]
    assert len(failures) == len(runs) and all(entry["alert"] and entry["reason"] == "InvalidDefinition" for entry in failures)
    assert "DROP" not in str(failures)  # what it said isn't logged
    assert len(world.sql("SELECT 1 FROM invoices")) == 8


def test_names_are_quoted_and_values_are_bound(database):
    columns, filters = read_definition({"columns": ["invoice_number", "status"], "filters": {"status": ["sent"], "dueFrom": "2027-01-01"}})
    query, values = report_query(columns, filters)
    with database.report_runs(1) as work:
        text = query.as_string(work._connection)
    assert 'SELECT "i"."number" AS "invoice_number", "i"."status" AS "status"' in text and '"i"."organization_id" = %(organization)s' in text
    assert "i.status = ANY(%(status)s)" in text and "i.due_date >= %(dueFrom)s" in text
    assert "2027" not in text and values == {"status": ["sent"], "dueFrom": date(2027, 1, 1)}


def test_row_level_security_holds_when_the_query_forgets_the_organization(database, organizations):
    """The second layer alone, for every table that these jobs read."""
    mine, other = organizations
    with database.exports(mine["id"]) as work:
        work._connection.execute("SET LOCAL ROLE duebird_reader")
        for table in ("invoices", "customers", "payments"):
            owners = {line["organization_id"] for line in work._connection.execute(f"SELECT organization_id FROM {table}")}
            assert owners == {mine["id"]}, table
    with pytest.raises(psycopg.Error), psycopg.connect(**settings("duebird_worker")) as connection:
        connection.execute("SET ROLE duebird_reader")
        connection.execute("SELECT organization_id FROM payments")  # no organization set


def test_the_querys_own_filter_holds_without_row_level_security(world, organizations):
    from src.db.table_queries import export_query
    mine, other = organizations
    for dataset in EXPORTS:
        columns, query, values = export_query(dataset, None, None)
        found = [str(line) for line in world.connection.execute(query, {"organization": mine["id"], **values})]  # as the administrator
        assert found and len(found) < len(world.sql(f"SELECT 1 FROM {dataset}")), dataset
        assert "Delta" not in str(found) and f"c@{other['id']}.test" not in str(found)


# --- CSV ---

@pytest.mark.parametrize("start", ["=", "+", "-", "@", "\t", "\r"])
def test_a_cell_that_starts_like_a_formula_gets_a_quote(start):
    """SC-RPT-1.3, also behind something that a program might drop (AB-47)."""
    for before in ("", '"', "\n", " ", "'", ' "', "\r\n"):
        text = f"{before}{start}cmd|' /C calc'!A0"
        assert cell(text) == f"'{text}", repr(text)


def test_other_cells_stay_as_they_are():
    for text in ("Cairo Books", "a=b", "5-3", "x@y.test", "", "شركة النيل", '"Quoted"', "line one\nline two"):
        assert cell(text) == text
    assert cell(None) == "" and cell(date(2027, 1, 31)) == "2027-01-31"
    assert cell("＝1+1").startswith("'")


def test_quotes_and_line_breaks_cant_start_a_new_cell():
    hostile = 'x",=1+1,"\r\n=2+2'
    content = to_csv(["name", "after"], [[hostile, "end"]]).decode()
    assert list(csv.reader(io.StringIO(content, newline=""))) == [["name", "after"], [hostile, "end"]]


def test_hostile_customers_are_harmless_in_a_real_report_and_export(world, database, files, organizations, report, export):
    mine, _ = organizations
    world.sql("UPDATE customers SET name = '=HYPERLINK(\"http://evil.test\")', address = '@SUM(A1)', tax_id = '-1' WHERE id = %s", mine["customer"]["id"])
    run, exported = report(mine, {"columns": ["customer_name"]}), export(mine, "customers")
    run_report(database, files, run)
    run_export(database, files, exported)
    assert {line["customer_name"] for line in read("reports", mine, run)} == {"'=HYPERLINK(\"http://evil.test\")"}
    [line] = read("exports", mine, exported)
    assert (line["name"][:2], line["address"], line["tax_id"], line["phone"]) == ("'=", "'@SUM(A1)", "'-1", "'+201234567890")


def test_a_file_has_a_largest_size(world, database, files, organizations, export, monkeypatch, logs):
    with pytest.raises(FileTooLarge):
        to_csv(["a"], (["x" * 100] for _ in iter(int, 1)), max_bytes=10_000)  # endless
    monkeypatch.setattr("src.reports.to_csv", lambda header, rows: to_csv(header, rows, max_bytes=10))
    exported = export(organizations[0], "customers")
    run_export(database, files, exported)
    assert row(world, "exports", exported)["status"] == "failed"
    assert [entry["reason"] for entry in logs() if entry["event"] == "export.failed"] == ["FileTooLarge"]


# --- Exports ---

@pytest.mark.parametrize("dataset, count", [("invoices", 4), ("customers", 1), ("payments", 2)])
def test_an_export_holds_the_rows_of_the_organization_on_its_row(world, database, files, organizations, export, dataset, count):
    """SC-API-3.1 (AB-50). There is nothing else that could say whose it is."""
    mine, other = organizations
    exported = export(mine, dataset)
    run_export(database, files, exported)
    lines = read("exports", mine, exported)
    assert len(lines) == count and list(lines[0]) == list(EXPORTS[dataset][2])
    ids = {str(line["public_id"]) for line in world.sql(f"SELECT public_id FROM {dataset} WHERE organization_id = %s", mine["id"])}
    assert {line["id"] for line in lines} == ids
    with pytest.raises(OutboundError, match="403"):
        read("exports", other, exported)


def test_payments_say_what_was_given_back(world, database, files, organizations, export):
    mine, _ = organizations
    world.sql("""INSERT INTO refunds (organization_id, payment_id, amount, reason, requested_by, via_api_token, status, finished_at, provider_refund_id)
                 SELECT p.organization_id, p.id, 150, 'Damaged', %s, false, 'succeeded', now(), 're_1' FROM payments p WHERE p.organization_id = %s AND p.amount = 400""", mine["user"], mine["id"])
    exported = export(mine, "payments")
    run_export(database, files, exported)
    assert [(line["amount"], line["amount_refunded"]) for line in read("exports", mine, exported)] == [("4.00", "1.50"), ("7.00", "0.00")]


def test_the_period_counts_both_days(world, database, files, organizations, export):
    mine, _ = organizations
    times = ("2026-03-01 00:00:00+00", "2026-03-31 23:59:59+00", "2026-04-01 00:00:00+00", "2026-02-28 23:59:59+00")
    for invoice, at in zip(world.sql("SELECT id FROM invoices WHERE organization_id = %s ORDER BY id", mine["id"]), times):
        world.sql("UPDATE invoices SET created_at = %s WHERE id = %s", at, invoice["id"])
    exported = export(mine, "invoices", "2026-03-01", "2026-03-31")
    run_export(database, files, exported)
    assert [line["created_at"] for line in read("exports", mine, exported)] == ["2026-03-01T00:00:00+00:00", "2026-03-31T23:59:59+00:00"]


# --- Jobs ---

@pytest.mark.parametrize("table", ["report_runs", "exports"])
def test_the_job_twice_or_at_once_makes_one_file(world, database, files, organizations, report, export, table, logs):
    mine, _ = organizations
    row_id, run = (report(mine, {"columns": ["status"]}), run_report) if table == "report_runs" else (export(mine, "invoices"), run_export)
    threads = [threading.Thread(target=run, args=(database, files, row_id)) for _ in range(3)]
    [thread.start() for thread in threads]
    [thread.join() for thread in threads]

    class Never:
        def add_report(self, *_):
            pytest.fail("stored again")
        add_export = add_report

    run(database, Never(), row_id)
    run(database, Never(), str(uuid.uuid4()))
    assert row(world, table, row_id) == {"status": "done", "attempts": 1}
    assert sorted(entry["event"].split(".")[1] for entry in logs()) == ["done", "ignored", "ignored", "ignored", "ignored"]


class Down:
    def add_report(self, *_):
        raise OutboundError("files_answered_503")
    add_export = add_report


def test_failures_are_tried_three_times_then_given_up(world, database, organizations, export, logs):
    exported = export(organizations[0], "invoices")
    for attempt, status in ((1, "queued"), (2, "queued"), (3, "failed")):
        run_export(database, Down(), exported)
        assert row(world, "exports", exported) == {"status": status, "attempts": attempt}
        assert database.take_due_exports(10) == []
    assert [entry.get("alert") for entry in logs() if entry["event"] == "export.failed"] == [None, None, True]


def test_a_job_whose_worker_died_runs_again_but_not_forever(world, database, files, organizations, export):
    exported = export(organizations[0], "invoices")
    world.sql("UPDATE exports SET status = 'running', attempts = 1, claimed_at = now() - interval '11 minutes', next_attempt_at = now()")
    assert (database.take_due_exports(10), database.take_due_exports(10)) == ([exported], [])
    run_export(database, files, exported)
    assert row(world, "exports", exported) == {"status": "done", "attempts": 2}
    world.sql("UPDATE exports SET status = 'running', attempts = 3, claimed_at = now() - interval '11 minutes'")
    run_export(database, Down(), exported)
    assert row(world, "exports", exported) == {"status": "failed", "attempts": 3}


def test_a_run_of_a_report_that_was_changed_meanwhile_doesnt_count(world, database, files, organizations, report, logs):
    run = report(organizations[0], {"columns": ["status"]})

    class ChangedMeanwhile:
        def add_report(self, *arguments):
            world.sql("UPDATE report_runs SET status = 'cancelled' WHERE public_id = %s", run)
            files.add_report(*arguments)

    run_report(database, ChangedMeanwhile(), run)
    assert row(world, "report_runs", run)["status"] == "cancelled"
    assert logs()[-1]["event"] == "report.overtaken"


def test_every_report_runs_once_a_night(world, database, organizations, report):
    first, second = (report(organization, {"columns": ["status"]}) for organization in organizations)
    assert database.plan_report_runs(10) == []  # both ran today, or are about to
    world.sql("UPDATE report_runs SET status = 'done'")
    assert database.plan_report_runs(10) == []  # also once they're finished
    world.sql("UPDATE report_runs SET requested_at = now() - interval '1 day'")
    world.sql("UPDATE report_runs SET requested_at = now() - interval '91 days' WHERE public_id = %s", second)
    planned = database.plan_report_runs(10)
    assert len(planned) == 2 and database.plan_report_runs(10) == []
    assert {str(line["public_id"]) for line in world.sql("SELECT public_id FROM report_runs")} == {first, *planned}  # the oldest is forgotten
    # One that is being changed at this moment waits for the next look, and holds nothing up.
    world.sql("UPDATE report_runs SET status = 'done', requested_at = now() - interval '1 day'")
    with psycopg.connect(**settings("postgres")) as other:
        other.execute("SELECT 1 FROM reports WHERE organization_id = %s FOR UPDATE", [organizations[0]["id"]])
        assert len(database.plan_report_runs(10)) == 1
    assert len(database.plan_report_runs(10)) == 1


def test_queries_run_as_a_role_that_reads_and_does_nothing_else(world, database, organizations):
    """SC-RPT-1.2. If a query ever were hostile after all, this is all it could do."""
    with database.exports(organizations[0]["id"]) as work:
        assert list(work.rows("SELECT current_user", {})) == [("duebird_reader",)]
    assert world.sql("SELECT rolsuper, rolbypassrls, rolcanlogin FROM pg_roles WHERE rolname = 'duebird_reader'") == [{"rolsuper": False, "rolbypassrls": False, "rolcanlogin": False}]
    assert world.sql("SELECT 1 FROM pg_class WHERE pg_has_role('duebird_reader', relowner, 'MEMBER')") == []
    for statement in ("UPDATE invoices SET notes = 'x'", "DELETE FROM customers", "INSERT INTO payments DEFAULT VALUES", "SELECT * FROM users", "SELECT * FROM api_keys",
                      "SELECT secret_salt FROM webhook_endpoints", "SELECT * FROM pay_links", "SELECT recipient FROM invoice_sends", "UPDATE exports SET status = 'done'",
                      "SELECT provider_payment_id FROM payments", "SELECT reason FROM refunds"):
        with pytest.raises(psycopg.errors.InsufficientPrivilege), database.exports(organizations[0]["id"]) as work:
            work._connection.execute("SET LOCAL ROLE duebird_reader")
            work._connection.execute(statement)


def test_the_rest_of_the_worker_can_change_none_of_it_and_reads_no_contact_details(database, organizations):
    for statement in ("UPDATE reports SET definition = '{}'", "INSERT INTO reports DEFAULT VALUES", "INSERT INTO report_runs DEFAULT VALUES", "INSERT INTO exports DEFAULT VALUES",
                      "UPDATE exports SET organization_id = 1", "UPDATE exports SET dataset = 'customers'", "SELECT email FROM customers", "SELECT * FROM payments", "SELECT * FROM refunds",
                      "SELECT * FROM api_keys", "DELETE FROM exports"):
        with pytest.raises(psycopg.errors.InsufficientPrivilege), database.exports(organizations[0]["id"]) as work:
            work._connection.execute(statement)


def test_the_workers_account_only_adds_these_files(files, organizations):
    organization, name = organizations[0]["public_id"], uuid.uuid4()
    files.add_export(organization, name, b"x")
    for kind in ("exports", "reports", "receipts"):
        with pytest.raises(OutboundError, match="403"):
            files._request("GET", kind, organization, name)
