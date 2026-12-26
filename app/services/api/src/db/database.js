// The tenant-scoped entry point to PostgreSQL (ADR-002). Code outside src/db/
// gets repositories bound to one organization, never a connection or raw query.
import { createRepositories } from "./repositories.js";

export function createDatabase(pool) {
  async function withConnection(work) {
    const client = await pool.connect();
    let result;
    try {
      result = await work(client);
    } catch (error) {
      // Close the connection rather than reuse whatever state it's in.
      client.release(error);
      throw error;
    }
    // Second guard against carrying an organization into the pool (T-TEN-35).
    // The work is already committed, so a failure here only costs a connection.
    await client.query("RESET app.current_org").then(() => client.release(), (error) => client.release(error));
    return result;
  }

  async function withOrganization(context, work) {
    const organizationId = context?.organizationId;
    if (!/^[1-9]\d*$/.test(String(organizationId))) throw new TypeError("an organization context is required");
    return withConnection(async (client) => {
      await client.query("BEGIN");
      try {
        // Local to this transaction, so it can't follow the connection back
        // into the pool.
        await client.query("SELECT set_config('app.current_org', $1, true)", [String(organizationId)]);
        const result = await work(createRepositories((text, values) => client.query(text, values), { organizationId }));
        await client.query("COMMIT");
        return result;
      } catch (error) {
        await client.query("ROLLBACK").catch(() => {});
        throw error;
      }
    });
  }

  return {
    withOrganization,

    // From a verified token subject to { organizationId, userId }, or null.
    async resolveCaller(subject) {
      const { rows } = await withConnection((client) =>
        client.query("SELECT organization_id, user_id FROM resolve_caller($1)", [subject]));
      if (rows.length !== 1) return null;
      return Object.freeze({ organizationId: String(rows[0].organization_id), userId: String(rows[0].user_id) });
    },

    // A new organization reserves its ID first, then is written inside its own
    // tenant context, so creation needs no exception to the policies.
    async createOrganization({ name, owner }) {
      const { rows } = await withConnection((client) =>
        client.query("SELECT nextval('organizations_id_seq') AS id"));
      const organizationId = String(rows[0].id);
      await withOrganization({ organizationId }, async ({ organization, users }) => {
        await organization.create({ name });
        await users.create({ ...owner, role: "owner" });
      });
      return { organizationId };
    },
  };
}
