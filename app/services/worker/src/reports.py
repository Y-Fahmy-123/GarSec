"""Saved reports (RPT-1) and data exports (API-3): rows of one organization, to CSV, to the
file store.

The job names a row. The organization, and what to select, come from that row (SC-X.14,
SC-API-3.1), and the query runs as a role that row-level security applies to. Running a job
twice is harmless (SC-X.13): the first one claims the row, and the file has the row's own ID."""
from .csv_files import FileTooLarge, money, to_csv
from .db.table_queries import MONEY, InvalidDefinition, export_query, read_definition, report_query
from .http.safe_client import OutboundError
from .log import log

MAX_ATTEMPTS = 3
# So that a spreadsheet reads names in Arabic as what they are.
BYTE_ORDER_MARK = b"\xef\xbb\xbf"


def _write(work, columns, query, values):
    formatted = ([money(value) if name in MONEY else value for name, value in zip(columns, row)] for row in work.rows(query, values))
    return to_csv(columns, formatted)


def _run(kind, open_work, organization_id, row_id, make, add_file):
    """`make`: from the claimed row to the file's content. `add_file`: stores it."""
    if organization_id is None:
        log(f"{kind}.ignored", id=row_id, reason="missing")
        return
    with open_work(organization_id) as work:
        row = work.start(row_id, MAX_ATTEMPTS)
    if row is None:
        log(f"{kind}.ignored", id=row_id, reason="not_waiting")
        return
    try:
        with open_work(organization_id) as work:
            content = make(work, row)
        add_file(row["organization"], row["public_id"], content)
    except (InvalidDefinition, FileTooLarge) as error:  # it would fail the same way again
        with open_work(organization_id) as work:
            work.finish(row, "failed")
        log(f"{kind}.failed", alert=True, id=row_id, reason=type(error).__name__)
        return
    except OutboundError as error:
        last = row["attempt"] >= MAX_ATTEMPTS
        with open_work(organization_id) as work:
            if last:
                work.finish(row, "failed")
            else:
                work.try_later(row, minutes=2 ** row["attempt"])
        log(f"{kind}.failed", id=row_id, attempt=row["attempt"], reason=error.code, **({"alert": True} if last else {}))
        return
    with open_work(organization_id) as work:
        finished = work.finish(row, "done")
    log(f"{kind}.done" if finished else f"{kind}.overtaken", id=row_id, size=len(content))


def run_report(database, files, run_id):
    def make(work, row):
        columns, filters = read_definition(row["definition"])
        return BYTE_ORDER_MARK + _write(work, columns, *report_query(columns, filters))
    _run("report", database.report_runs, database.organization_of_report_run(run_id), run_id, make, files.add_report)


def run_export(database, files, export_id):
    def make(work, row):
        return _write(work, *export_query(row["dataset"], row["from_date"], row["to_date"]))
    _run("export", database.exports, database.organization_of_export(export_id), export_id, make, files.add_export)
