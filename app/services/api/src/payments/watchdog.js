// Raises an alert when reconciliation hasn't finished for 26 hours (SC-PAY-3.2). It
// runs in the API on purpose: if the scheduler or the worker is what stopped,
// neither could report it (T-MON-18).
import { describeError } from "../log.js";

const MAX_AGE_MS = 26 * 60 * 60_000;
const EVERY_MS = 15 * 60_000;

export function createReconciliationWatchdog({ database, log, now = Date.now }) {
  async function check() {
    try {
      const last = await database.lastReconciliation();
      // Not knowing is a reason to look, too.
      if (last && now() - new Date(last).getTime() <= MAX_AGE_MS) return;
      log("reconciliation.stale", { alert: true, lastFinishedAt: last });
    } catch (error) {
      log("reconciliation.unknown", { alert: true, ...describeError(error) });
    }
  }
  return {
    check,
    start() {
      check();
      const timer = setInterval(check, EVERY_MS);
      timer.unref();
      return () => clearInterval(timer);
    },
  };
}
