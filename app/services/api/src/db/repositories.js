// Tenant repositories. They exist only inside `database.withOrganization`, and
// every statement names organization_id itself; row-level security is the second
// layer, not the only one. There is no lookup by ID alone.

export function createRepositories(query, { organizationId }) {
  return {
    organization: {
      async get() {
        const { rows } = await query(
          `SELECT public_id AS "publicId", name, created_at AS "createdAt"
             FROM organizations WHERE id = $1`,
          [organizationId]);
        return rows[0] ?? null;
      },
      async create({ name }) {
        await query("INSERT INTO organizations (id, name) VALUES ($1, $2)", [organizationId, name]);
      },
    },
    users: {
      async findById(userId) {
        const { rows } = await query(
          `SELECT public_id AS "publicId", email, display_name AS "displayName", role
             FROM users WHERE organization_id = $1 AND id = $2`,
          [organizationId, userId]);
        return rows[0] ?? null;
      },
      async create({ keycloakSubject, email, displayName, role }) {
        await query(
          `INSERT INTO users (organization_id, keycloak_subject, email, display_name, role)
           VALUES ($1, $2, $3, $4, $5)`,
          [organizationId, keycloakSubject, email, displayName, role]);
      },
    },
  };
}
