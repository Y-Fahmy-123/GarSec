// What the owners of an organization can see about staff who looked at it (ORG-5).
import { badRequest } from "../errors.js";

const present = ({ publicId, at, event, staffId, staffName, userPublicId, userDisplayName, reason, target }) => ({
  id: publicId, at, event,
  actor: { id: staffId, displayName: `${staffName} (Duebird staff)` },
  onBehalfOf: userPublicId ? { id: userPublicId, displayName: userDisplayName } : null,
  ...(reason && { reason }), ...(target && { target }),
});

export const createAuditLog = ({ database }) => ({
  list: ({ membership, filters }) => database.withOrganization(membership, async ({ auditEvents }) => {
    if (filters.cursor && !await auditEvents.find(filters.cursor)) throw badRequest();
    return (await auditEvents.list(filters)).map(present);
  }),
});
