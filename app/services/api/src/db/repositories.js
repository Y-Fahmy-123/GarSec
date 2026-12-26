// Tenant repositories. They exist only inside `database.withOrganization`, and
// every statement names organization_id itself; row-level security is the second
// layer, not the only one. There is no lookup by ID alone.

const MEMBER = `m.public_id AS "publicId", m.user_id AS "userId", m.role, m.created_at AS "joinedAt",
  u.public_id AS "userPublicId", u.email, u.display_name AS "displayName", u.keycloak_subject AS "keycloakSubject"`;

export function createRepositories(query, { organizationId }) {
  const first = async (text, values) => (await query(text, values)).rows[0] ?? null;

  const members = {
    async list() {
      const { rows } = await query(
        `SELECT ${MEMBER} FROM memberships m JOIN users u ON u.id = m.user_id
          WHERE m.organization_id = $1 AND m.status = 'active' ORDER BY m.id LIMIT 100`,
        [organizationId]);
      return rows;
    },
    find: (memberId) => first(
      `SELECT ${MEMBER} FROM memberships m JOIN users u ON u.id = m.user_id
        WHERE m.organization_id = $1 AND m.public_id = $2 AND m.status = 'active'`,
      [organizationId, memberId]),
    findByUser: (userId) => first(
      `SELECT ${MEMBER} FROM memberships m JOIN users u ON u.id = m.user_id
        WHERE m.organization_id = $1 AND m.user_id = $2 AND m.status = 'active'`,
      [organizationId, userId]),
    // Emails are unique in Keycloak but not here: a person can also have an
    // identity from this organization's provider. The older membership wins.
    findByEmail: (email) => first(
      `SELECT ${MEMBER} FROM memberships m JOIN users u ON u.id = m.user_id
        WHERE m.organization_id = $1 AND u.email = $2 AND m.status = 'active' ORDER BY m.id LIMIT 1`,
      [organizationId, email]),
    async ownerEmails() {
      const { rows } = await query(
        `SELECT u.email FROM memberships m JOIN users u ON u.id = m.user_id
          WHERE m.organization_id = $1 AND m.role = 'owner' AND m.status = 'active'`,
        [organizationId]);
      return rows.map((row) => row.email);
    },
    // Someone who is already a member keeps their role; someone who was removed
    // comes back with the new one.
    async add({ userId, role }) {
      await query(
        `INSERT INTO memberships (organization_id, user_id, role) VALUES ($1, $2, $3)
         ON CONFLICT (organization_id, user_id) DO UPDATE SET role = EXCLUDED.role, status = 'active', updated_at = now()
           WHERE memberships.status = 'removed'`,
        [organizationId, userId, role]);
    },
    // Locks the owners, so two requests can't each remove "the other" one.
    async isLastOwner(memberId) {
      const { rows } = await query(
        `SELECT public_id AS "publicId" FROM memberships
          WHERE organization_id = $1 AND role = 'owner' AND status = 'active' ORDER BY id FOR UPDATE`,
        [organizationId]);
      return rows.length === 1 && rows[0].publicId === memberId;
    },
    // Null if the member already has that role.
    setRole: (memberId, role) => first(
      `UPDATE memberships SET role = $3, updated_at = now()
        WHERE organization_id = $1 AND public_id = $2 AND role <> $3 RETURNING public_id AS "publicId"`,
      [organizationId, memberId, role]),
    async remove({ publicId, userId, email }) {
      await query(
        "UPDATE memberships SET status = 'removed', updated_at = now() WHERE organization_id = $1 AND public_id = $2",
        [organizationId, publicId]);
      // An open invite, to them or from them, would be a way back in.
      await query(
        "DELETE FROM invites WHERE organization_id = $1 AND accepted_at IS NULL AND (email = $2 OR invited_by = $3)",
        [organizationId, email, userId]);
    },
    // Returns the person's accounts in the duebird-sso realm, to sign out there too.
    async endSessions(userId) {
      await query(
        `UPDATE users SET sessions_ended_at = now()
          WHERE id = $2 AND EXISTS (SELECT 1 FROM memberships m WHERE m.organization_id = $1 AND m.user_id = users.id)`,
        [organizationId, userId]);
      const { rows } = await query(
        "SELECT subject FROM user_identities WHERE organization_id = $1 AND user_id = $2", [organizationId, userId]);
      return rows.map((row) => row.subject);
    },
  };

  return {
    organization: {
      get: () => first(
        `SELECT public_id AS "publicId", name, created_at AS "createdAt"
           FROM organizations WHERE id = $1`,
        [organizationId]),
      async create({ name, referralCode }) {
        await query("INSERT INTO organizations (id, name, referred_by_code) VALUES ($1, $2, $3)",
          [organizationId, name, referralCode ?? null]);
      },
    },
    members,
    users: {
      async register({ keycloakSubject = null, email, displayName }) {
        const row = await first("SELECT id FROM register_user($1, $2, $3) AS id", [keycloakSubject, email, displayName]);
        return String(row.id);
      },
    },
    signups: {
      use: (tokenHash) => first(
        `SELECT organization_name AS "organizationName", referral_code AS "referralCode" FROM use_signup($1)`, [tokenHash]),
    },
    invites: {
      create: ({ email, role, tokenHash, invitedBy, lifetimeSeconds }) => first(
        `INSERT INTO invites (organization_id, email, role, token_hash, invited_by, expires_at)
         VALUES ($1, $2, $3, $4, $5, now() + make_interval(secs => $6))
         RETURNING public_id AS "publicId", email, role, expires_at AS "expiresAt"`,
        [organizationId, email, role, tokenHash, invitedBy, lifetimeSeconds]),
      // Marks it used in the same statement that checks it, so it works once.
      accept: ({ tokenHash, email }) => first(
        `UPDATE invites SET accepted_at = now()
          WHERE organization_id = $1 AND token_hash = $2 AND email = $3 AND accepted_at IS NULL AND expires_at > now()
          RETURNING role`,
        [organizationId, tokenHash, email]),
    },
    sso: {
      get: () => first(
        `SELECT protocol, issuer, client_id AS "clientId", enforced, version FROM sso_configs WHERE organization_id = $1`,
        [organizationId]),
      async save({ protocol, issuer, clientId = null, enforced, version }) {
        // Identities from another issuer aren't the same people.
        await query(
          `DELETE FROM user_identities WHERE organization_id = $1
              AND NOT EXISTS (SELECT 1 FROM sso_configs c WHERE c.organization_id = $1 AND c.version = $2)`,
          [organizationId, version]);
        await query(
          `INSERT INTO sso_configs (organization_id, protocol, issuer, client_id, enforced, version)
           VALUES ($1, $2, $3, $4, $5, $6)
           ON CONFLICT (organization_id) DO UPDATE SET protocol = EXCLUDED.protocol, issuer = EXCLUDED.issuer,
             client_id = EXCLUDED.client_id, enforced = EXCLUDED.enforced, version = EXCLUDED.version, updated_at = now()`,
          [organizationId, protocol, issuer, clientId, enforced, version]);
      },
      async findIdentity(subject) {
        const row = await first(
          `SELECT user_id AS "userId" FROM user_identities WHERE organization_id = $1 AND subject = $2`, [organizationId, subject]);
        return row && String(row.userId);
      },
      async addIdentity({ subject, userId }) {
        await query(
          `INSERT INTO user_identities (organization_id, subject, user_id) VALUES ($1, $2, $3)
           ON CONFLICT (organization_id, subject) DO NOTHING`,
          [organizationId, subject, userId]);
      },
      async sessionsEndedAt(userId) {
        const row = await first(
          `SELECT u.sessions_ended_at AS "endedAt" FROM users u JOIN memberships m ON m.user_id = u.id
            WHERE m.organization_id = $1 AND u.id = $2`, [organizationId, userId]);
        return row?.endedAt ?? null;
      },
    },
    domains: {
      async list() {
        const { rows } = await query(
          "SELECT domain, status FROM sso_domains WHERE organization_id = $1 ORDER BY id LIMIT 100", [organizationId]);
        return rows;
      },
      add: ({ domain, txtToken }) => first(
        // Adding it again returns the record that's already there.
        `INSERT INTO sso_domains (organization_id, domain, txt_token) VALUES ($1, $2, $3)
         ON CONFLICT (organization_id, domain) DO UPDATE SET domain = EXCLUDED.domain
         RETURNING public_id AS "publicId", domain, status, txt_token AS "txtToken"`,
        [organizationId, domain, txtToken]),
      find: (domainId) => first(
        `SELECT public_id AS "publicId", domain, status, txt_token AS "txtToken" FROM sso_domains
          WHERE organization_id = $1 AND public_id = $2`,
        [organizationId, domainId]),
      findVerified: (domain) => first(
        `SELECT public_id AS "publicId", domain, status, txt_token AS "txtToken",
                checked_at < now() - interval '7 days' AS "checkDue"
           FROM sso_domains WHERE organization_id = $1 AND domain = $2 AND status = 'verified'`,
        [organizationId, domain]),
      setStatus: (domainId, status) => first(
        `UPDATE sso_domains SET status = $3, checked_at = now() WHERE organization_id = $1 AND public_id = $2
         RETURNING public_id AS "publicId", domain, status, txt_token AS "txtToken"`,
        [organizationId, domainId, status]),
    },
  };
}
