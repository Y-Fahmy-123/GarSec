// Data exports (API-3), the only way to take data out in bulk. The API authorizes one and
// records it, with the organization that the request was authorized for (SC-API-3.1). The
// worker writes the file from that row (app/services/worker/src/exports.py).
import { ApiError, notFound } from "../errors.js";
import { describeError } from "../log.js";

const LINK_SECONDS = 15 * 60; // ADR-007

export function createExports({ database, files, jobs, log }) {
  return {
    async start({ membership, fields: { dataset, from, to }, requester, apiKey }, requestId) {
      if (from && to && from > to) throw new ApiError(400, "bad_period", "`from` can't be after `to`.");
      const made = await database.withOrganization(membership, ({ exports }) =>
        exports.create({ dataset, from, to, requestedBy: requester.id, apiKeyId: apiKey?.id }));
      const about = { requestId, organizationId: membership.organizationPublicId, actor: requester.publicId, target: made.publicId };
      log("export.started", { ...about, dataset, apiKeyId: apiKey?.publicId });
      await jobs.publish("general.run_export", { export_id: made.publicId })
        .catch((error) => log("jobs.publish_failed", { ...about, ...describeError(error) }));
      return { id: made.publicId, status: made.status };
    },

    async get({ membership, exportId, actor }, requestId) {
      const found = await database.withOrganization(membership, ({ exports }) => exports.find(exportId));
      if (!found) throw notFound();
      const { publicId, status, dataset, hasFile } = found;
      if (!hasFile) return { id: publicId, status };
      log("export.link_issued", { requestId, organizationId: membership.organizationPublicId, actor, target: publicId });
      return { id: publicId, status, downloadUrl: files.link(
        { kind: "exports", organization: membership.organizationPublicId, id: publicId },
        { type: "text/csv; charset=utf-8", name: `${dataset}.csv`, seconds: LINK_SECONDS }) };
    },
  };
}
