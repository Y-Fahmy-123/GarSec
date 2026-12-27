// The tenant-scoped entry point to PostgreSQL (ADR-002). Code outside src/db/
// gets repositories bound to one organization, never a connection or raw query.
import { createRepositories } from "./repositories.js";

export function createConnections(pool) {
  return async function withConnection(work) {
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
  };
}

export function createDatabase(pool) {
  const withConnection = createConnections(pool);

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

  // One value from one of the narrow functions in the migrations.
  async function lookup(text, values) {
    const { rows } = await withConnection((client) => client.query(text, values));
    return rows[0]?.id == null ? null : String(rows[0].id);
  }

  return {
    withOrganization,

    // From the subject of a verified direct sign-in to the person and every
    // organization it opens, or null if nobody has that account.
    async resolveCaller(subject) {
      const { rows } = await withConnection((client) =>
        client.query("SELECT * FROM resolve_caller($1)", [subject]));
      if (rows.length === 0) return null;
      const [person] = rows;
      return {
        user: { id: String(person.user_id), publicId: person.user_public_id, email: person.email, displayName: person.display_name },
        sessionsEndedAt: person.sessions_ended_at,
        memberships: rows.filter((row) => row.organization_id !== null).map((row) => Object.freeze({
          organizationId: String(row.organization_id), organizationPublicId: row.organization_public_id,
          organizationName: row.organization_name, role: row.role,
        })),
      };
    },

    // The organization that owns a provider in the duebird-sso realm, or null.
    resolveSsoOrganization: (publicId) => lookup("SELECT id FROM resolve_sso_organization($1) AS id", [publicId]),
    // For staff only: these look across organizations, and the database records who did
    // (migration 010).
    resolveOrganization: (publicId) => lookup("SELECT id FROM resolve_organization($1) AS id", [publicId]),
    async staffSearchOrganizations({ q, staffId, staffName, ip, requestId }) {
      const { rows } = await withConnection((client) => client.query(
        `SELECT public_id AS "publicId", name, created_at AS "createdAt" FROM staff_search_organizations($1, $2, $3, $4, $5)`, [q, staffId, staffName, ip, requestId]));
      return rows;
    },
    async staffListJobs({ staffId, staffName, ip, requestId }) {
      const { rows } = await withConnection((client) => client.query(
        `SELECT job, job_id AS "jobId", status, attempts, error, requested_at AS "requestedAt" FROM staff_list_jobs($1, $2, $3, $4)`, [staffId, staffName, ip, requestId]));
      return rows;
    },

    resolveInvite: (tokenHash) => lookup("SELECT id FROM resolve_invite($1) AS id", [tokenHash]),

    // The organization of an API key that still works, or null.
    checkApiKey: (keyId, keyHash) => lookup("SELECT id FROM check_api_key($1, $2) AS id", [keyId, keyHash]),
    resolveApiKey: (keyId) => lookup("SELECT id FROM resolve_api_key($1) AS id", [keyId]),

    resolvePayLink: (tokenHash) => lookup("SELECT id FROM resolve_pay_link($1) AS id", [tokenHash]),
    resolveReportLink: (tokenHash) => lookup("SELECT id FROM resolve_report_link($1) AS id", [tokenHash]),

    // When reconciliation last finished, for the watchdog (SC-PAY-3.2).
    async lastReconciliation() {
      const { rows } = await withConnection((client) => client.query("SELECT last_reconciliation() AS at"));
      return rows[0].at;
    },

    async startSignup({ tokenHash, email, organizationName, referralCode = null, lifetimeSeconds }) {
      await withConnection((client) => client.query(
        "SELECT FROM start_signup($1, $2, $3, $4, make_interval(secs => $5))",
        [tokenHash, email, organizationName, referralCode, lifetimeSeconds]));
    },
    // The email of a signup that can still be verified, or null.
    findSignup: (tokenHash) => lookup("SELECT id FROM find_signup($1) AS id", [tokenHash]),

    // Uses up the signup and creates its organization and first owner, or
    // returns null if it was used in the meantime. A new organization reserves
    // its ID first, then is written inside its own tenant context, so creation
    // needs no exception to the policies.
    async createOrganization({ tokenHash, owner }) {
      const { rows } = await withConnection((client) =>
        client.query("SELECT nextval('organizations_id_seq') AS id"));
      const organizationId = String(rows[0].id);
      return withOrganization({ organizationId }, async ({ signups, organization, users, members }) => {
        const signup = await signups.use(tokenHash);
        if (!signup) return null;
        await organization.create({ name: signup.organizationName, referralCode: signup.referralCode });
        await members.add({ userId: await users.register(owner), role: "owner" });
        return organization.get();
      });
    },
  };
}
