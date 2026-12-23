# Spike 1 result — tenant isolation in the worker

| | |
|---|---|
| Date | 2026-12-23 |
| Branch | [`spike/1-rls`](https://github.com/Y-Fahmy-123/GarSec/tree/spike/1-rls/spikes/1-rls) (full output in `output.txt`) |
| Answer | **Yes** |

## Results

| # | Criterion | Result | Evidence |
|---|---|---|---|
| 1 | Nightly job over 1,000 organizations and 200,000 invoices in under 5 minutes | Pass | 1.8 seconds for 100,000 updated rows. One cross-tenant statement took 0.65 seconds. |
| 2 | A worker query with no tenant filter sees only the current organization | Pass | Organization 7 only. Writing a row for organization 8 is refused too. |
| 3 | A second request on the same connection never sees the first one's organization | Pass | The next query fails with an error |
| 4 | A query with no organization set fails | Pass | `unrecognized configuration parameter` on a new connection |
| 5 | The lookup function resolves a pay token; a direct read of the table fails | Pass | The function returns the organization and invoice; the direct read is an error |

## Controls

- With `BYPASSRLS`, the same query with no filter saw **all 1,000 organizations**.
- With plain `SET` instead of `SET LOCAL`, the next request on the connection saw organization 7's rows.

## What surprised us

- The feared cost doesn't exist. The first design gave up tenant isolation to save about one second a night.
- After `SET LOCAL` ends, the setting becomes an **empty string** rather than unset. The query still fails, but with a different message (`invalid input syntax for type bigint`). Tests should expect "an error", not one exact text.

## What changes in the ADR

Nothing in the decision. ADR-002 is accepted.

## What P4 must remember

- Policies don't apply to a table's owner. The application must never connect as `duebird_migrator`. The lookup functions depend on this exception, so turning on `FORCE ROW LEVEL SECURITY` would break them.
- `SET LOCAL` can't take a bound parameter. Use `SELECT set_config('app.current_org', $1, true)`, never string formatting.
