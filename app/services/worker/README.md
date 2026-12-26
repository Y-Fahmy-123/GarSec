# Worker

Duebird's background jobs ([ADR-004](../../../docs/adr/ADR-004-job-queue.md)): Python, Celery, Redis. One image, three processes.

| Process | Jobs | Database role | Secrets |
|---|---|---|---|
| `worker-general` (`src/general.py`) | `general.send_invoice`, `general.sweep_sends` | `duebird_worker` | Its own Redis and database passwords |
| `worker-money` (`src/money.py`) | `money.reconcile`, `money.purge_events` | `duebird_recon` | The same, and **the payment provider's key** |
| `scheduler` (`src/beat.py`) | None. Adds the recurring ones to the queues | None | Its Redis password |

The other two refuse to start if they are given the provider's key.

## Rules for a job

1. **Its arguments are IDs,** declared in `@job(app, name, "row_id")`. Anything else in the message is refused (SC-X.10).
2. **It acts on the row.** Lock it, check that its state allows the work, and take every value from the database (SC-X.14).
3. **Running it twice is harmless** (SC-X.13). Record the step before doing what can't be undone.
4. **It logs IDs and outcomes only.** An error leaves the job as its type, never its text.
5. Outbound HTTP goes through `src/http/safe_client.py`, SQL lives in `src/db/`, and email goes through `src/mail.py`.

## Test

`make test SERVICE=worker` from `app/`. It needs Docker only: the tests bring a real PostgreSQL and Redis, with the deployed roles, migrations and access rules, and start real Celery processes.

## Change a dependency

Edit `requirements.in`, then make the pinned files again:

```bash
docker run --rm -v "$PWD:/w" -w /w python:3.12-slim sh -c 'pip install -q pip-tools &&
  pip-compile -q --generate-hashes --strip-extras -o requirements.txt requirements.in &&
  pip-compile -q --generate-hashes --strip-extras -o requirements-test.txt requirements-test.in'
```

After a Celery upgrade, check that `test_queue.py` still passes: the API writes Celery's message format by itself, and Redis allows only the commands Celery uses today.
