// What Duebird's own staff can do (ADR-008): find an organization, look at it, see the
// product as one of its users, and watch the background jobs. Nothing here changes a
// customer's data. Every step is recorded in the transaction that carries it out, with who
// it was, so without a record nothing is shown.
import { ApiError, conflict, notFound } from "../errors.js";

export const IMPERSONATION_MS = 30 * 60_000;

export function createBackoffice({ database, sessions, staffEmailDomain, log, now = Date.now }) {
  const by = (staff, { ip, requestId }) => ({ staffId: staff.subject, staffName: staff.name, ip, requestId });
  const isStaffAddress = (email) => email.toLowerCase().endsWith(`@${staffEmailDomain}`);

  async function inOrganization(organizationPublicId, work) {
    const organizationId = await database.resolveOrganization(organizationPublicId);
    if (!organizationId) throw notFound();
    return database.withOrganization({ organizationId }, (repositories) => work(repositories, organizationId));
  }

  const endedEvent = ({ impersonation }, about) => ({
    event: "admin.impersonation_ended", onBehalfOf: impersonation.userId, reason: impersonation.reason, ...about });

  return {
    async search({ staff, q, ...request }) {
      if (!q || q.trim().length < 2) throw new ApiError(400, "search_too_short", "Type at least 2 characters of a name, or an organization's ID.");
      const found = await database.staffSearchOrganizations({ q: q.trim(), ...by(staff, request) });
      log("admin.org_search", { requestId: request.requestId, staff: staff.subject, count: found.length });
      return found.map(({ publicId, name, createdAt }) => ({ id: publicId, name, createdAt }));
    },

    async view({ staff, organizationPublicId, ...request }) {
      const { publicId, name, createdAt, users } = await inOrganization(organizationPublicId, async ({ organization, members, auditEvents }) => {
        await auditEvents.add({ event: "admin.org_viewed", ...by(staff, request) });
        return { ...await organization.get(), users: await members.list() };
      });
      log("admin.org_viewed", { requestId: request.requestId, staff: staff.subject, organizationId: publicId });
      return { id: publicId, name, createdAt, users: users.map((user) => ({ id: user.userPublicId, displayName: user.displayName, role: user.role })) };
    },

    // Shows the product as one member of this organization sees it. The session names both
    // people from now on, under a new ID (SC-AUTH-3.4).
    async impersonate({ staff, organizationPublicId, userId, reason, res, ...request }) {
      if (staff.impersonation) throw conflict("already_impersonating", "End the current view first.");
      const about = by(staff, request);
      const impersonation = await inOrganization(organizationPublicId, async ({ members, auditEvents }, organizationId) => {
        const target = await members.findByPublicUser(userId);
        // Staff accounts are in a realm of their own, all with an address in one domain
        // (staff-tokens.js). Whoever has such an address here isn't a customer (SC-ADM-2.3).
        if (!target || isStaffAddress(target.email)) {
          log("admin.impersonation_refused", { requestId: request.requestId, staff: staff.subject, target: userId, reason: target ? "staff_account" : "not_a_member" });
          throw notFound();
        }
        await auditEvents.add({ event: "admin.impersonation_started", onBehalfOf: target.userId, reason, ...about });
        return { organizationId, organizationPublicId, userId: String(target.userId), userPublicId: userId, reason, expiresAt: now() + IMPERSONATION_MS };
      });
      await sessions.change(res, staff, { impersonation });
      log("admin.impersonation_started", { requestId: request.requestId, staff: staff.subject, organizationId: organizationPublicId, onBehalfOf: userId });
      return { expiresAt: new Date(impersonation.expiresAt).toISOString() };
    },

    // Also when the staff member signs out in the middle of it.
    async endImpersonation({ staff, res, ...request }) {
      if (!staff.impersonation) throw notFound();
      const { organizationId, organizationPublicId, userPublicId } = staff.impersonation;
      await database.withOrganization({ organizationId }, ({ auditEvents }) => auditEvents.add(endedEvent(staff, by(staff, request))));
      if (res) await sessions.change(res, staff, { impersonation: undefined });
      log("admin.impersonation_ended", { requestId: request.requestId, staff: staff.subject, organizationId: organizationPublicId, onBehalfOf: userPublicId });
    },

    // One entry for each thing staff look at, or try to change, as someone else (SC-ADM-2.2).
    recordView: ({ staff, operation, objectId, refused, ...request }) => database.withOrganization(
      { organizationId: staff.impersonation.organizationId }, ({ auditEvents }) => auditEvents.add({
        event: refused ? "admin.change_refused" : "admin.viewed_as_user", onBehalfOf: staff.impersonation.userId, reason: staff.impersonation.reason,
        target: objectId ? `${operation} ${objectId}` : operation, ...by(staff, request) })),

    // IDs, states and kinds of errors. No arguments, no error text, and nothing to press
    // (SC-ADM-3.2, SC-ADM-3.3).
    async jobs({ staff, ...request }) {
      return (await database.staffListJobs(by(staff, request))).map(({ job, jobId, status, attempts, error, requestedAt }) => (
        { job, id: jobId, status, attempts, error, requestedAt }));
    },
  };
}
