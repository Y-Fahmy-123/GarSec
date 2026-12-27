# Worker

Duebird's background jobs ([ADR-004](../../../docs/adr/ADR-004-job-queue.md)): Python, Celery, Redis. One image, three processes.

| Process | Jobs | Database role | Secrets |
|---|---|---|---|
| `worker-general` (`src/general.py`) | `general.send_invoice`, `general.render_pdf`, `general.send_reminder`, `general.deliver_webhook`, `general.run_report`, `general.run_export`, a sweep for each, `general.plan_reminders` and `general.plan_reports` | `duebird_worker`, and `duebird_reader` while it reads rows for a report or export | Its own Redis, database and file store passwords, the tax and SMS providers' keys, and the key that webhook signing secrets are made from |
| `worker-money` (`src/money.py`) | `money.refund` and its sweep, `money.reconcile`, `money.purge_events` | `duebird_recon` | The same, and **the payment provider's key** |
| `scheduler` (`src/beat.py`) | None. Adds the recurring ones to the queues | None | Its Redis password |

The other two refuse to start if they are given the provider's key.

## Rules for a job

1. **Its arguments are IDs,** declared in `@job(app, name, "row_id")`. Anything else in the message is refused (SC-X.10).
2. **It acts on the row.** Lock it, check that its state allows the work, and take every value from the database (SC-X.14).
3. **Running it twice is harmless** (SC-X.13). Record the step before doing what can't be undone.
4. **It logs IDs and outcomes only.** An error leaves the job as its type, never its text.
5. Outbound HTTP goes through `src/http/safe_client.py` (`public_client` there for an address that a customer chose), SQL lives in `src/db/`, email goes through `src/mail.py`, text messages through `src/sms.py`, and files through `src/files.py`. Rows for a file are selected in `src/db/table_queries.py`, and a CSV is written by `src/csv_files.py`, which keeps formulas out. HTML comes from the templates in `src/documents/`, where every value is escaped.

## Test

`make test SERVICE=worker` from `app/`. It needs Docker only: the tests bring a real PostgreSQL, Redis, file store, renderer and mock SMS provider, with the deployed roles, migrations and access rules, and start real Celery processes.

## Fonts

`src/documents/fonts/` has Noto Sans (Latin, Greek, Cyrillic) and Noto Naskh Arabic, cut down to those scripts, under the [Open Font License](src/documents/fonts/OFL.txt). They're embedded in every page, because the renderer can load nothing. Text in another script, such as Chinese, shows as empty boxes until a font for it is added.

## Change a dependency

Edit `requirements.in`, then make the pinned files again:

```bash
docker run --rm -v "$PWD:/w" -w /w python:3.12-slim sh -c 'pip install -q pip-tools &&
  pip-compile -q --generate-hashes --strip-extras -o requirements.txt requirements.in &&
  pip-compile -q --generate-hashes --strip-extras -o requirements-test.txt requirements-test.in'
```

After a Celery upgrade, check that `test_queue.py` still passes: the API writes Celery's message format by itself, and Redis allows only the commands Celery uses today.
