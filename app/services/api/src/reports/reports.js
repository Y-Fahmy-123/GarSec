// Saved reports (RPT-1). The API checks and stores a definition, and the worker runs it: when
// it's saved, and every night (app/services/worker/src/reports.py). Columns and filters are
// names from the contract's lists, and only the worker turns them into a query.
import { ApiError, conflict, notFound } from "../errors.js";
import { describeError } from "../log.js";

export const MAX_REPORTS = 50; // for an organization: each one is work every night

const present = ({ publicId, name, definition, lastRunAt }) => ({ id: publicId, name, ...definition, lastRunAt });
const definitionOf = ({ columns, filters }) => ({ columns, ...(filters && { filters }) });

export function createReports({ database, files, jobs, log }) {
  const about = (membership, actor, target, requestId) => ({ requestId, organizationId: membership.organizationPublicId, actor, target });

  // After the commit. If it's lost, the worker's sweep finds the row.
  const start = (runId, fields) => jobs.publish("general.run_report", { run_id: runId })
    .catch((error) => log("jobs.publish_failed", { ...fields, ...describeError(error) }));

  return {
    list: ({ membership }) => database.withOrganization(membership, async ({ reports }) => (await reports.list()).map(present)),

    async create({ membership, fields, creator }, requestId) {
      const { report, runId } = await database.withOrganization(membership, async ({ reports }) => {
        if (await reports.count() >= MAX_REPORTS) throw conflict("too_many_reports", `An organization can save ${MAX_REPORTS} reports. Delete one first.`);
        const made = await reports.create({ name: fields.name, definition: definitionOf(fields), createdBy: creator.id });
        return { report: made, runId: await reports.startRun(made.id) };
      });
      const event = about(membership, creator.publicId, report.publicId, requestId);
      log("report.created", event);
      await start(runId, event);
      return present({ ...report, lastRunAt: null });
    },

    // Replaces the definition. Output of the old one isn't offered any more.
    async update({ membership, reportId, fields, actor }, requestId) {
      const { report, runId } = await database.withOrganization(membership, async ({ reports }) => {
        const changed = await reports.update(reportId, { name: fields.name, definition: definitionOf(fields) });
        if (!changed) throw notFound();
        return { report: changed, runId: await reports.startRun(changed.id) };
      });
      const event = about(membership, actor, reportId, requestId);
      log("report.updated", event);
      await start(runId, event);
      return present({ ...report, lastRunAt: null });
    },

    async remove({ membership, reportId, actor }, requestId) {
      if (!await database.withOrganization(membership, ({ reports }) => reports.remove(reportId))) throw notFound();
      log("report.deleted", about(membership, actor, reportId, requestId));
    },

    // A link that works for 5 minutes, or null while the first run isn't finished.
    async output({ membership, reportId }) {
      const run = await database.withOrganization(membership, async ({ reports }) => {
        if (!await reports.find(reportId)) throw notFound();
        return reports.latestRun(reportId);
      });
      if (run?.status === "done") {
        return files.link({ kind: "reports", organization: membership.organizationPublicId, id: run.publicId },
          { type: "text/csv; charset=utf-8", name: "report.csv" });
      }
      if (run) return null;
      throw new ApiError(404, "no_output", "This report has no output. The next run is tonight.");
    },
  };
}
