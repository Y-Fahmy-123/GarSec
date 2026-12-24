# Spike 2 result — sending jobs from Express to Python

| | |
|---|---|
| Date | 2026-12-23 |
| Branch | [`spike/2-queue`](https://github.com/Y-Fahmy-123/GarSec/tree/spike/2-queue/spikes/2-queue) (full output in `output.txt`) |
| Versions | Celery 5.7.0, kombu 5.7.0, Redis 7, Node 22, `redis` 6 |
| Answer | **Yes, with changes** |

## Results

| # | Criterion | Result | Evidence |
|---|---|---|---|
| 1 | A job from our own Node code runs, with its result, retries and delay | Pass | Result returned; "succeeded after 2 retries"; a 5-second delay honoured |
| 2 | Publisher under about 150 lines, one maintained dependency | Pass | 41 lines, depends on `redis` only |
| 3 | The worker refuses pickle | Pass | `Refusing to deserialize untrusted content of type pickle` |
| 4 | Bad arguments are rejected and visible | Pass | The job is stored as `FAILURE` with `ValidationError` |
| 5 | Redis refuses clients with no password and limits each account | Pass | The API's account can run one command (`LPUSH`) on one key. `CONFIG`, `FLUSHALL`, `KEYS` and reading results are all refused. |
| 6 | A crash mid-refund runs the job again but pays once | Pass | Provider called twice, paid once |

## Controls

- A worker that accepts pickle **ran the attacker's command** (`id`) when it read the message.
- Redis with no password answered `CONFIG GET` from anyone.
- Without the idempotency key, the same crash **paid the refund twice**.

## What surprised us

1. **Our own test lied twice.** First the worker failed to start, and "pickle refused" looked like a pass because nothing was running. Later, two workers shared a counter, so one test's late retry landed in the other's result. The controls exposed both. The script now stops if a worker isn't running.
2. **Long delays run jobs twice.** One job delayed longer than the visibility timeout ran **twice**, with no crash and no attack. Webhook retries with long backoff would hit this.
3. **Celery's remote control is an attack surface.** It lets anyone who can write to Redis stop workers or cancel jobs. It can be switched off.
4. **Lost jobs come back slowly:** about 100 seconds after the crash, although the visibility timeout was 8 seconds.
5. **Failed jobs store their error text,** including the values that failed validation. The job dashboard would show them.

## What changes in the ADR

- Remote control is off in every worker.
- No job is delayed longer than 5 minutes. Longer waits are stored in the database (`webhook_deliveries.next_attempt_at`), and the scheduler picks up what's due.
- The visibility timeout is 15 minutes and every job has a hard time limit of 5 minutes, so a running job is never handed out a second time.
- Stored results contain the error type only, and expire after 24 hours.

## What P4 must remember

- Use the access rules in `redis/users.acl` as the starting point. Celery needs `EVALSHA` and `SCRIPT LOAD` for its locks; `EVAL` can stay blocked.
- Not tested here: the job dashboard (Flower) with these access rules and remote control off. Test it in P3.
