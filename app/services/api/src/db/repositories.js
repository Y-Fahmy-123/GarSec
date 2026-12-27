// Tenant repositories. They exist only inside `database.withOrganization`, and
// every statement names organization_id itself; row-level security is the second
// layer, not the only one. There is no lookup by ID alone.

const MEMBER = `m.public_id AS "publicId", m.user_id AS "userId", m.role, m.created_at AS "joinedAt",
  u.public_id AS "userPublicId", u.email, u.display_name AS "displayName", u.keycloak_subject AS "keycloakSubject"`;

const CUSTOMER = `c.public_id AS "publicId", c.name, c.email, c.phone, c.address, c.tax_id AS "taxId",
  c.credit_balance AS "creditBalance", c.created_at AS "createdAt"`;

const CHECKOUT = `s.id, s.public_id AS "publicId", s.provider_session_id AS "providerSessionId", s.amount, s.currency, s.status,
  s.redirect_url AS "redirectUrl", s.expires_at <= now() AS "isOver"`;

const API_KEY = `k.id, k.public_id AS "publicId", k.name, k.prefix, k.scopes, k.last_used_at AS "lastUsedAt", k.expires_at AS "expiresAt",
  u.id AS "creatorId", u.public_id AS "creatorPublicId", u.display_name AS "creatorDisplayName"`;
const ACTIVE_KEY = "k.revoked_at IS NULL AND (k.expires_at IS NULL OR k.expires_at > now())";

const INVOICE = `i.id, i.public_id AS "publicId", i.number, i.status, i.currency, i.subtotal, i.tax, i.total,
  i.amount_paid AS "amountPaid", i.amount_credited AS "amountCredited", to_char(i.due_date, 'YYYY-MM-DD') AS "dueDate",
  i.notes, i.created_at AS "createdAt", u.public_id AS "creatorPublicId", u.display_name AS "creatorDisplayName",
  i.tax_rate AS "taxRate", i.tax_jurisdiction AS "taxJurisdiction",
  (SELECT s.error FROM invoice_sends s WHERE s.organization_id = i.organization_id AND s.invoice_id = i.id ORDER BY s.id DESC LIMIT 1) AS "sendError",
  i.customer_name AS "retainedName", i.customer_tax_id AS "retainedTaxId",
  c.public_id AS "customerPublicId", c.name AS "customerName", c.email AS "customerEmail", c.phone AS "customerPhone",
  c.address AS "customerAddress", c.tax_id AS "customerTaxId", c.credit_balance AS "customerCreditBalance",
  c.created_at AS "customerCreatedAt"`;

// The only text a request's `sort` can turn into (SC-X.5, SC-INV-3.1).
const INVOICE_SORTS = Object.freeze({
  dueDate: { column: "due_date", order: "ASC", after: ">" },
  "-dueDate": { column: "due_date", order: "DESC", after: "<" },
  total: { column: "total", order: "ASC", after: ">" },
  "-total": { column: "total", order: "DESC", after: "<" },
  createdAt: { column: "created_at", order: "ASC", after: ">" },
  "-createdAt": { column: "created_at", order: "DESC", after: "<" },
});

export function createRepositories(query, { organizationId }) {
  const first = async (text, values) => (await query(text, values)).rows[0] ?? null;

  // Makes requests that count towards a daily limit take turns, so each sees the
  // ones before it. NO KEY, because every new row that names the organization holds
  // a key lock on it, and two requests that each hold one would block each other.
  // Take it after the locks on customers and invoices.
  const lockOrganization = () => query(
    // nosemgrep: sql-without-organization -- this table's own ID is the organization
    "SELECT id FROM organizations WHERE id = $1 FOR NO KEY UPDATE", [organizationId]);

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
    findByPublicUser: (userPublicId) => first(
      `SELECT ${MEMBER} FROM memberships m JOIN users u ON u.id = m.user_id
        WHERE m.organization_id = $1 AND u.public_id = $2 AND m.status = 'active'`,
      [organizationId, userPublicId]),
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
        `SELECT public_id AS "publicId", name, created_at AS "createdAt", logo_id AS "logoId", logo_type AS "logoType"
           FROM organizations WHERE id = $1`,
        [organizationId]),
      async create({ name, referralCode }) {
        await query("INSERT INTO organizations (id, name, referred_by_code) VALUES ($1, $2, $3)",
          [organizationId, name, referralCode ?? null]);
      },
      account: () => first(
        `SELECT o.plan, o.credit_balance AS "creditBalance", o.referral_code AS "referralCode", o.created_at AS "createdAt",
                (SELECT count(*) FROM referrals r WHERE r.organization_id = $1) AS "referredOrganizations",
                (SELECT coalesce(sum(r.credit_amount), 0) FROM referrals r WHERE r.organization_id = $1) AS "creditEarned"
           FROM organizations o WHERE o.id = $1`,
        [organizationId]),
      async setLogo({ id, type }) {
        // nosemgrep: sql-without-organization -- this table's own ID is the organization
        await query("UPDATE organizations SET logo_id = $2, logo_type = $3 WHERE id = $1", [organizationId, id, type]);
      },
    },
    members,
    // What staff did here. This role can add to it and read it, and nothing else.
    auditEvents: {
      async add({ event, staffId, staffName, onBehalfOf = null, reason = null, target = null, ip, requestId }) {
        await query(
          `INSERT INTO audit_events (organization_id, event, staff_id, staff_name, on_behalf_of, reason, target, ip, request_id)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
          [organizationId, event, staffId, staffName, onBehalfOf, reason, target, ip, requestId]);
      },
      find: (eventId) => first("SELECT id FROM audit_events WHERE organization_id = $1 AND public_id = $2", [organizationId, eventId]),
      // Newest first. Without the address staff worked from: that's for us, not for customers.
      async list({ cursor = null, limit }) {
        const { rows } = await query(
          `SELECT e.public_id AS "publicId", e.at, e.event, e.staff_id AS "staffId", e.staff_name AS "staffName", e.reason, e.target,
                  u.public_id AS "userPublicId", u.display_name AS "userDisplayName"
             FROM audit_events e LEFT JOIN users u ON u.id = e.on_behalf_of
            WHERE e.organization_id = $1
              AND ($2::uuid IS NULL OR e.id < (SELECT p.id FROM audit_events p WHERE p.organization_id = $1 AND p.public_id = $2::uuid))
            ORDER BY e.id DESC LIMIT $3`,
          [organizationId, cursor, limit]);
        return rows;
      },
    },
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
    customers: {
      // `cursor` is the ID of the last customer on the page before.
      async list({ q = null, cursor = null, limit }) {
        const { rows } = await query(
          `SELECT ${CUSTOMER} FROM customers c
            WHERE c.organization_id = $1
              AND ($2::text IS NULL OR strpos(lower(concat_ws(chr(10), c.name, c.email, c.tax_id)), lower($2::text)) > 0)
              AND ($3::uuid IS NULL OR c.id > (SELECT p.id FROM customers p WHERE p.organization_id = $1 AND p.public_id = $3::uuid))
            ORDER BY c.id LIMIT $4`,
          [organizationId, q, cursor, limit]);
        return rows;
      },
      find: (customerId) => first(
        `SELECT ${CUSTOMER} FROM customers c WHERE c.organization_id = $1 AND c.public_id = $2`, [organizationId, customerId]),
      // For an invoice about to refer to it: it can't be deleted meanwhile.
      hold: (customerId) => first(
        "SELECT id FROM customers WHERE organization_id = $1 AND public_id = $2 FOR KEY SHARE", [organizationId, customerId]),
      create: ({ name, email = null, phone = null, address = null, taxId = null }) => first(
        `INSERT INTO customers AS c (organization_id, name, email, phone, address, tax_id)
         VALUES ($1, $2, $3, $4, $5, $6) RETURNING ${CUSTOMER}`,
        [organizationId, name, email, phone, address, taxId]),
      // Fields that aren't given stay as they are.
      update: (customerId, { name, email = null, phone = null, address = null, taxId = null }) => first(
        `UPDATE customers AS c SET name = $3, email = coalesce($4, c.email), phone = coalesce($5, c.phone),
                address = coalesce($6, c.address), tax_id = coalesce($7, c.tax_id), updated_at = now()
          WHERE c.organization_id = $1 AND c.public_id = $2 RETURNING ${CUSTOMER}`,
        [organizationId, customerId, name, email, phone, address, taxId]),
      // Issued invoices keep the name and tax ID, and nothing else survives
      // (SC-CUS-1.2). The foreign key empties customer_id on every invoice.
      // "sending" if an email to them is going out at this moment: that invoice
      // is about to be issued, and must keep the name. Roll back then.
      async remove(customerId) {
        const customer = await first(
          "SELECT id FROM customers WHERE organization_id = $1 AND public_id = $2 FOR UPDATE", [organizationId, customerId]);
        if (!customer) return false;
        // The addresses go too. A queued send without one is cancelled.
        const { rows: sends } = await query(
          `UPDATE invoice_sends s SET recipient = NULL FROM invoices i
            WHERE s.organization_id = $1 AND i.organization_id = $1 AND i.id = s.invoice_id AND i.customer_id = $2
            RETURNING s.status`,
          [organizationId, customer.id]);
        if (sends.some(({ status }) => status === "sending")) return "sending";
        // Everyone who was reminded, too. Those are people at the customer.
        await query(
          `UPDATE reminder_messages m SET recipient = NULL FROM reminders r, invoices i
            WHERE m.organization_id = $1 AND r.organization_id = $1 AND i.organization_id = $1
              AND r.id = m.reminder_id AND i.id = r.invoice_id AND i.customer_id = $2`,
          [organizationId, customer.id]);
        await query(
          `UPDATE invoices i SET customer_name = c.name, customer_tax_id = c.tax_id, updated_at = now()
             FROM customers c
            WHERE i.organization_id = $1 AND c.organization_id = $1 AND c.id = $2 AND i.customer_id = c.id
              AND i.issued_at IS NOT NULL AND i.customer_name IS NULL`,
          [organizationId, customer.id]);
        await query("DELETE FROM customers WHERE organization_id = $1 AND id = $2", [organizationId, customer.id]);
        return true;
      },
    },
    invoices: {
      async list({ q = null, status = null, sort = "-createdAt", cursor = null, limit }) {
        if (!Object.hasOwn(INVOICE_SORTS, sort)) throw new TypeError("unknown sort");
        const { column, order, after } = INVOICE_SORTS[sort];
        const { rows } = await query(
          `SELECT ${INVOICE} FROM invoices i
             LEFT JOIN customers c ON c.organization_id = $1 AND c.id = i.customer_id
             LEFT JOIN users u ON u.id = i.created_by
            WHERE i.organization_id = $1
              AND ($2::text IS NULL OR strpos(lower(concat_ws(chr(10), i.number, c.name, i.customer_name)), lower($2::text)) > 0)
              AND ($3::text IS NULL OR i.status = $3::text)
              AND ($4::uuid IS NULL OR (i.${column}, i.id) ${after}
                (SELECT p.${column}, p.id FROM invoices p WHERE p.organization_id = $1 AND p.public_id = $4::uuid))
            ORDER BY i.${column} ${order}, i.id ${order} LIMIT $5`,
          [organizationId, q, status, cursor, limit]);
        return rows;
      },
      find: (invoiceId) => first(
        `SELECT ${INVOICE} FROM invoices i
           LEFT JOIN customers c ON c.organization_id = $1 AND c.id = i.customer_id
           LEFT JOIN users u ON u.id = i.created_by
          WHERE i.organization_id = $1 AND i.public_id = $2`,
        [organizationId, invoiceId]),
      async lineItems(id) {
        const { rows } = await query(
          `SELECT description, quantity, unit_amount AS "unitAmount" FROM invoice_line_items
            WHERE organization_id = $1 AND invoice_id = $2 ORDER BY position`,
          [organizationId, id]);
        return rows;
      },
      // Locks it until the transaction ends. Adding a payment needs the same
      // row, so none can appear between the void guard and the void.
      lock: (invoiceId) => first(
        "SELECT id, status FROM invoices WHERE organization_id = $1 AND public_id = $2 FOR UPDATE", [organizationId, invoiceId]),
      async create({ customerId, dueDate, notes = null, subtotal, tax, total, createdBy }) {
        const { last } = await first(
          // nosemgrep: sql-without-organization -- this table's own ID is the organization
          "UPDATE organizations SET last_invoice_number = last_invoice_number + 1 WHERE id = $1 RETURNING last_invoice_number AS last",
          [organizationId]);
        return first(
          `INSERT INTO invoices (organization_id, number, customer_id, due_date, notes, subtotal, tax, total, created_by)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING id, public_id AS "publicId"`,
          [organizationId, `INV-${String(last).padStart(6, "0")}`, customerId, dueDate, notes, subtotal, tax, total, createdBy]);
      },
      async updateDraft(id, { customerId, dueDate, notes = null, subtotal, tax, total }) {
        await query(
          `UPDATE invoices SET customer_id = $3, due_date = $4, notes = coalesce($5, notes),
                  subtotal = $6, tax = $7, total = $8, updated_at = now(),
                  tax_rate = NULL, tax_jurisdiction_code = NULL, tax_jurisdiction = NULL
            WHERE organization_id = $1 AND id = $2 AND status = 'draft'`,
          [organizationId, id, customerId, dueDate, notes, subtotal, tax, total]);
      },
      async replaceLineItems(id, lineItems) {
        await query("DELETE FROM invoice_line_items WHERE organization_id = $1 AND invoice_id = $2", [organizationId, id]);
        await query(
          `INSERT INTO invoice_line_items (organization_id, invoice_id, position, description, quantity, unit_amount)
           SELECT $1, $2, item.position, item.description, item.quantity, item.unit_amount
             FROM unnest($3::text[], $4::bigint[], $5::bigint[]) WITH ORDINALITY AS item (description, quantity, unit_amount, position)`,
          [organizationId, id, lineItems.map((item) => item.description), lineItems.map((item) => item.quantity),
            lineItems.map((item) => item.unitAmount)]);
      },
      // Null if it isn't allowed: money that was received, even if it was given
      // back since, rules it out (SC-INV-5.1). So does a payment that waits for a
      // person to look at it. One that failed or never finished doesn't. Lock the
      // invoice first.
      void: (id) => first(
        `UPDATE invoices i SET status = 'void', updated_at = now()
          WHERE i.organization_id = $1 AND i.id = $2 AND i.status IN ('draft', 'sent')
            AND NOT EXISTS (SELECT 1 FROM payments p WHERE p.organization_id = $1 AND p.invoice_id = i.id
                              AND p.status IN ('succeeded', 'refunded'))
            AND NOT EXISTS (SELECT 1 FROM checkout_sessions s
                             WHERE s.organization_id = $1 AND s.invoice_id = i.id AND s.status = 'held')
          RETURNING i.id`,
        [organizationId, id]),
    },
    sends: {
      // Queued or going out: until that ends, the invoice stays as it was approved.
      active: (invoiceId) => first(
        "SELECT id FROM invoice_sends WHERE organization_id = $1 AND invoice_id = $2 AND status IN ('queued', 'sending')",
        [organizationId, invoiceId]),
      latest: (invoiceId) => first(
        "SELECT status, uncertain FROM invoice_sends WHERE organization_id = $1 AND invoice_id = $2 ORDER BY id DESC LIMIT 1",
        [organizationId, invoiceId]),
      // How many addresses the people of a new organization have written to in the last
      // day, with invoices and reminders, counting `recipients`. Null once one of its
      // invoices is paid (SC-INV-2.2). Locks the organization, so requests at the same
      // moment can't each pass. An address that was deleted still counts, as one of its
      // own. Reminders on the schedule don't: they only go to who got the invoice.
      async recipientsToday(recipients) {
        await lockOrganization();
        const { count } = await first(
          `SELECT CASE WHEN EXISTS (SELECT 1 FROM invoices WHERE organization_id = $1 AND status = 'paid') THEN NULL ELSE
              (SELECT count(DISTINCT lower(address)) + count(*) FILTER (WHERE address IS NULL) FROM (
                 SELECT recipient FROM invoice_sends WHERE organization_id = $1 AND requested_at > now() - interval '24 hours'
                 UNION ALL
                 SELECT m.recipient FROM reminder_messages m JOIN reminders r ON r.organization_id = $1 AND r.id = m.reminder_id
                  WHERE m.organization_id = $1 AND r.requested_by IS NOT NULL AND m.requested_at > now() - interval '24 hours'
                 UNION ALL
                 SELECT unnest($2::text[])) AS written (address)) END AS count`,
          [organizationId, recipients]);
        return count === null ? null : Number(count);
      },
      create: ({ invoiceId, requestedBy, recipient }) => first(
        `INSERT INTO invoice_sends (organization_id, invoice_id, requested_by, recipient) VALUES ($1, $2, $3, $4)
         RETURNING public_id AS "publicId"`,
        [organizationId, invoiceId, requestedBy, recipient]),
    },
    pdfs: {
      current: (invoiceId) => first(
        `SELECT public_id AS "publicId", status FROM invoice_pdfs
          WHERE organization_id = $1 AND invoice_id = $2 AND status IN ('queued', 'ready')`,
        [organizationId, invoiceId]),
      create: (invoiceId) => first(
        `INSERT INTO invoice_pdfs (organization_id, invoice_id) VALUES ($1, $2) ON CONFLICT DO NOTHING RETURNING public_id AS "publicId"`,
        [organizationId, invoiceId]),
    },
    payLinks: {
      // The one invoice a link opens, while there is something to pay. Locked, so
      // it can't be voided or paid until the transaction ends.
      invoice: (tokenHash) => first(
        `SELECT i.id, i.number, i.status, i.currency, i.total, i.amount_paid AS "amountPaid", i.amount_credited AS "amountCredited",
                to_char(i.due_date, 'YYYY-MM-DD') AS "dueDate"
           FROM pay_links l JOIN invoices i ON i.organization_id = $1 AND i.id = l.invoice_id
          WHERE l.organization_id = $1 AND l.token_hash = $2 AND i.status IN ('sent', 'partially_paid') FOR UPDATE OF i`,
        [organizationId, tokenHash]),
      // A second report about the same message changes nothing.
      async report(reportTokenHash, reason) {
        await query(
          `INSERT INTO abuse_reports (organization_id, pay_link_id, reason)
           SELECT l.organization_id, l.id, $3 FROM pay_links l WHERE l.organization_id = $1 AND l.report_token_hash = $2
           ON CONFLICT DO NOTHING`,
          [organizationId, reportTokenHash, reason]);
      },
    },
    payments: {
      // `cursor` is the ID of the last one on the page before. What was given back is what
      // the provider confirmed.
      async list({ cursor = null, limit }) {
        const { rows } = await query(
          `SELECT p.public_id AS "publicId", i.public_id AS "invoicePublicId", p.amount, p.currency, p.status, p.created_at AS "createdAt",
                  (SELECT coalesce(sum(r.amount), 0) FROM refunds r
                    WHERE r.organization_id = $1 AND r.payment_id = p.id AND r.status = 'succeeded') AS "amountRefunded"
             FROM payments p JOIN invoices i ON i.organization_id = $1 AND i.id = p.invoice_id
            WHERE p.organization_id = $1
              AND ($2::uuid IS NULL OR p.id > (SELECT q.id FROM payments q WHERE q.organization_id = $1 AND q.public_id = $2::uuid))
            ORDER BY p.id LIMIT $3`,
          [organizationId, cursor, limit]);
        return rows;
      },
      find: (paymentId) => first(
        `SELECT public_id AS "publicId", currency FROM payments WHERE organization_id = $1 AND public_id = $2`, [organizationId, paymentId]),
    },
    // This role can't write refunds or credit notes. The functions of migration
    // 007 do, for the organization of the transaction, after checking the amount
    // under a lock. Each answers with an outcome.
    refunds: {
      // In the last 24 hours, whatever became of them.
      async countToday() {
        await lockOrganization();
        const { all, withToken } = await first(
          `SELECT count(*) AS "all", count(*) FILTER (WHERE via_api_token) AS "withToken" FROM refunds
            WHERE organization_id = $1 AND requested_at > now() - interval '24 hours'`,
          [organizationId]);
        return { all: Number(all), withToken: Number(withToken) };
      },
      request: ({ paymentId, amount, reason, requestedBy, viaApiToken }) => first(
        `SELECT outcome, refund_id AS "publicId", refund_time AS "createdAt" FROM request_refund($1, $2, $3, $4, $5)`,
        [paymentId, amount, reason, requestedBy, viaApiToken]),
    },
    creditNotes: {
      async countToday() {
        await lockOrganization();
        const { count } = await first(
          "SELECT count(*) AS count FROM credit_notes WHERE organization_id = $1 AND created_at > now() - interval '24 hours'",
          [organizationId]);
        return Number(count);
      },
      issue: ({ invoiceId, amount, reason, createdBy }) => first(
        `SELECT outcome, note_id AS "publicId", note_time AS "createdAt" FROM issue_credit_note($1, $2, $3, $4)`,
        [invoiceId, amount, reason, createdBy]),
      find: (creditNoteId) => first(
        "SELECT id FROM credit_notes WHERE organization_id = $1 AND public_id = $2", [organizationId, creditNoteId]),
      // `cursor` is the ID of the last one on the page before.
      async list({ cursor = null, limit }) {
        const { rows } = await query(
          `SELECT n.public_id AS "publicId", i.public_id AS "invoicePublicId", n.amount, n.created_at AS "createdAt"
             FROM credit_notes n JOIN invoices i ON i.organization_id = $1 AND i.id = n.invoice_id
            WHERE n.organization_id = $1
              AND ($2::uuid IS NULL OR n.id > (SELECT p.id FROM credit_notes p WHERE p.organization_id = $1 AND p.public_id = $2::uuid))
            ORDER BY n.id LIMIT $3`,
          [organizationId, cursor, limit]);
        return rows;
      },
    },
    // Use them through src/idempotency.js.
    idempotency: {
      // Null if the key is taken. Waits for a transaction that is taking it now.
      claim: (key, fingerprint) => first(
        `INSERT INTO idempotency_keys (organization_id, key, fingerprint) VALUES ($1, $2, $3)
         ON CONFLICT (organization_id, key) DO NOTHING RETURNING id`,
        [organizationId, key, fingerprint]),
      find: (key) => first(
        "SELECT fingerprint, answer FROM idempotency_keys WHERE organization_id = $1 AND key = $2", [organizationId, key]),
      async finish(key, answer) {
        await query("UPDATE idempotency_keys SET answer = $3 WHERE organization_id = $1 AND key = $2",
          [organizationId, key, JSON.stringify(answer)]);
      },
    },
    attachments: {
      // Without file_id: no answer names it (SC-ATT-1.3).
      async list(invoiceId, { cursor = null, limit }) {
        const { rows } = await query(
          `SELECT a.public_id AS "publicId", a.file_name AS "fileName", a.content_type AS "contentType", a.size, a.created_at AS "createdAt"
             FROM attachments a
            WHERE a.organization_id = $1 AND a.invoice_id = $2 AND a.deleted_at IS NULL
              AND ($3::uuid IS NULL OR a.id > (SELECT p.id FROM attachments p WHERE p.organization_id = $1 AND p.public_id = $3::uuid))
            ORDER BY a.id LIMIT $4`,
          [organizationId, invoiceId, cursor, limit]);
        return rows;
      },
      add: ({ invoiceId, fileId, fileName, contentType, size, uploadedBy }) => first(
        `INSERT INTO attachments (organization_id, invoice_id, file_id, file_name, content_type, size, uploaded_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7)
         RETURNING public_id AS "publicId", file_name AS "fileName", content_type AS "contentType", size, created_at AS "createdAt"`,
        [organizationId, invoiceId, fileId, fileName, contentType, size, uploadedBy]),
      find: (attachmentId) => first(
        `SELECT file_id AS "fileId", file_name AS "fileName", content_type AS "contentType" FROM attachments
          WHERE organization_id = $1 AND public_id = $2 AND deleted_at IS NULL`,
        [organizationId, attachmentId]),
      // Also finds one whose deletion was cut short.
      markDeleted: (attachmentId) => first(
        `UPDATE attachments SET deleted_at = coalesce(deleted_at, now()) WHERE organization_id = $1 AND public_id = $2
         RETURNING file_id AS "fileId"`,
        [organizationId, attachmentId]),
      async remove(attachmentId) {
        await query("DELETE FROM attachments WHERE organization_id = $1 AND public_id = $2 AND deleted_at IS NOT NULL", [organizationId, attachmentId]);
      },
    },
    reports: {
      async list() {
        const { rows } = await query(
          `SELECT r.public_id AS "publicId", r.name, r.definition,
                  (SELECT max(n.finished_at) FROM report_runs n
                    WHERE n.organization_id = $1 AND n.report_id = r.id AND n.status = 'done' AND n.requested_at >= r.updated_at) AS "lastRunAt"
             FROM reports r WHERE r.organization_id = $1 ORDER BY r.id LIMIT 100`,
          [organizationId]);
        return rows;
      },
      async count() {
        await lockOrganization();
        const { count } = await first("SELECT count(*) AS count FROM reports WHERE organization_id = $1", [organizationId]);
        return Number(count);
      },
      create: ({ name, definition, createdBy }) => first(
        `INSERT INTO reports (organization_id, name, definition, created_by) VALUES ($1, $2, $3, $4)
         RETURNING id, public_id AS "publicId", name, definition`,
        [organizationId, name, JSON.stringify(definition), createdBy]),
      find: (reportId) => first("SELECT id FROM reports WHERE organization_id = $1 AND public_id = $2", [organizationId, reportId]),
      update: (reportId, { name, definition }) => first(
        `UPDATE reports SET name = $3, definition = $4, updated_at = now() WHERE organization_id = $1 AND public_id = $2
         RETURNING id, public_id AS "publicId", name, definition`,
        [organizationId, reportId, name, JSON.stringify(definition)]),
      // Its runs go with it. The files go when their time is up, and nothing links to them.
      remove: (reportId) => first(
        `DELETE FROM reports WHERE organization_id = $1 AND public_id = $2 RETURNING public_id AS "publicId"`, [organizationId, reportId]),
      // Asks for a run of the definition as it is now. One that is under way may have read
      // the old one, so it no longer counts. Create or update the report first: that locks it.
      async startRun(id) {
        await query(
          `UPDATE report_runs SET status = 'cancelled', finished_at = now()
            WHERE organization_id = $1 AND report_id = $2 AND status IN ('queued', 'running')`, [organizationId, id]);
        const { publicId } = await first(
          `INSERT INTO report_runs (organization_id, report_id) VALUES ($1, $2) RETURNING public_id AS "publicId"`, [organizationId, id]);
        return publicId;
      },
      // Of the current definition: the last output there is, or else the run that will make
      // it. Null if there is neither. The file store deletes a report after 90 days.
      latestRun: (reportId) => first(
        `SELECT n.public_id AS "publicId", n.status FROM report_runs n JOIN reports r ON r.organization_id = $1 AND r.id = n.report_id
          WHERE n.organization_id = $1 AND r.public_id = $2 AND n.requested_at >= r.updated_at
            AND (n.status IN ('queued', 'running') OR n.status = 'done' AND n.finished_at > now() - interval '89 days')
          ORDER BY n.status = 'done' DESC, n.id DESC LIMIT 1`,
        [organizationId, reportId]),
    },
    exports: {
      create: ({ dataset, from = null, to = null, requestedBy, apiKeyId = null }) => first(
        `INSERT INTO exports (organization_id, dataset, from_date, to_date, requested_by, api_key_id) VALUES ($1, $2, $3, $4, $5, $6)
         RETURNING public_id AS "publicId", status`,
        [organizationId, dataset, from, to, requestedBy, apiKeyId]),
      // The file store deletes the file after 7 days.
      find: (exportId) => first(
        `SELECT public_id AS "publicId", status, dataset, status = 'done' AND finished_at > now() - interval '6 days 23 hours' AS "hasFile"
           FROM exports WHERE organization_id = $1 AND public_id = $2`,
        [organizationId, exportId]),
    },
    // This role can't read a key's hash. Comparing one is check_api_key's work.
    apiKeys: {
      async list() {
        const { rows } = await query(
          `SELECT ${API_KEY} FROM api_keys k JOIN users u ON u.id = k.created_by WHERE k.organization_id = $1 AND ${ACTIVE_KEY} ORDER BY k.id LIMIT 100`,
          [organizationId]);
        return rows;
      },
      // `today`: made in the last 24 hours, whatever became of them.
      async count() {
        await lockOrganization();
        const { active, today } = await first(
          `SELECT count(*) FILTER (WHERE ${ACTIVE_KEY}) AS active, count(*) FILTER (WHERE k.created_at > now() - interval '24 hours') AS today
             FROM api_keys k WHERE k.organization_id = $1`,
          [organizationId]);
        return { active: Number(active), today: Number(today) };
      },
      create: ({ name, prefix, keyHash, scopes, expiresInDays = null, createdBy }) => first(
        `INSERT INTO api_keys (organization_id, name, prefix, key_hash, scopes, created_by, expires_at)
         VALUES ($1, $2, $3, $4, $5, $6, now() + make_interval(days => $7::integer))
         RETURNING public_id AS "publicId", name, prefix, scopes, last_used_at AS "lastUsedAt", expires_at AS "expiresAt"`,
        [organizationId, name, prefix, keyHash, scopes, createdBy, expiresInDays]),
      find: (keyId) => first(
        `SELECT ${API_KEY} FROM api_keys k JOIN users u ON u.id = k.created_by WHERE k.organization_id = $1 AND k.public_id = $2`, [organizationId, keyId]),
      // Null if it no longer works.
      use: (keyId) => first(
        `UPDATE api_keys AS k SET last_used_at = now() WHERE k.organization_id = $1 AND k.public_id = $2 AND ${ACTIVE_KEY} RETURNING k.scopes`,
        [organizationId, keyId]),
      revoke: (keyId) => first(
        `UPDATE api_keys SET revoked_at = now() WHERE organization_id = $1 AND public_id = $2 AND revoked_at IS NULL RETURNING public_id AS "publicId"`,
        [organizationId, keyId]),
      // The IDs of the keys that one person created and that still work.
      async createdBy(userId) {
        const { rows } = await query(
          `SELECT k.public_id AS "publicId" FROM api_keys k WHERE k.organization_id = $1 AND k.created_by = $2 AND ${ACTIVE_KEY}`, [organizationId, userId]);
        return rows.map(({ publicId }) => publicId);
      },
      // All of theirs but those in `keep`. Returns the IDs.
      async revokeCreatedBy(userId, keep = []) {
        const { rows } = await query(
          `UPDATE api_keys SET revoked_at = now()
            WHERE organization_id = $1 AND created_by = $2 AND revoked_at IS NULL AND public_id <> ALL ($3::uuid[]) RETURNING public_id AS "publicId"`,
          [organizationId, userId, keep]);
        return rows.map(({ publicId }) => publicId);
      },
    },
    // This role can't read the salt that the signing secret is made from.
    webhookEndpoints: {
      async list() {
        const { rows } = await query(
          `SELECT public_id AS "publicId", url, events, status, created_at AS "createdAt" FROM webhook_endpoints
            WHERE organization_id = $1 AND status <> 'deleted' ORDER BY id LIMIT 100`,
          [organizationId]);
        return rows;
      },
      async count() {
        await lockOrganization();
        const { count } = await first(
          "SELECT count(*) AS count FROM webhook_endpoints WHERE organization_id = $1 AND status <> 'deleted'", [organizationId]);
        return Number(count);
      },
      create: ({ url, events, salt, createdBy }) => first(
        `INSERT INTO webhook_endpoints (organization_id, url, events, secret_salt, created_by) VALUES ($1, $2, $3, $4, $5)
         RETURNING public_id AS "publicId", url, events, status, created_at AS "createdAt"`,
        [organizationId, url, events, salt, createdBy]),
      // The row stays, for the record of its deliveries. The worker cancels what is left.
      remove: (endpointId) => first(
        `UPDATE webhook_endpoints SET status = 'deleted' WHERE organization_id = $1 AND public_id = $2 AND status <> 'deleted'
         RETURNING public_id AS "publicId"`,
        [organizationId, endpointId]),
    },
    reminderSettings: {
      get: () => first(
        `SELECT enabled, days_after_due AS "daysAfterDue", channels FROM reminder_settings WHERE organization_id = $1`, [organizationId]),
      save: ({ enabled, daysAfterDue, channels }) => first(
        `INSERT INTO reminder_settings (organization_id, enabled, days_after_due, channels) VALUES ($1, $2, $3, $4)
         ON CONFLICT (organization_id) DO UPDATE SET enabled = EXCLUDED.enabled, days_after_due = EXCLUDED.days_after_due,
           channels = EXCLUDED.channels, updated_at = now()
         RETURNING enabled, days_after_due AS "daysAfterDue", channels`,
        [organizationId, enabled, daysAfterDue, channels]),
    },
    reminders: {
      // One that hasn't reached everyone yet. Lock the invoice first.
      active: (invoiceId) => first(
        `SELECT m.id FROM reminder_messages m JOIN reminders r ON r.organization_id = $1 AND r.id = m.reminder_id
          WHERE m.organization_id = $1 AND r.invoice_id = $2 AND m.status IN ('queued', 'sending') LIMIT 1`,
        [organizationId, invoiceId]),
      // Text messages in the last 24 hours, whatever became of them. Not those that the
      // limit itself stopped.
      async smsToday() {
        await lockOrganization();
        const { count } = await first(
          `SELECT count(*) AS count FROM reminder_messages
            WHERE organization_id = $1 AND channel = 'sms' AND error IS DISTINCT FROM 'sms_limit' AND requested_at > now() - interval '24 hours'`,
          [organizationId]);
        return Number(count);
      },
      // Returns the messages' IDs.
      async request({ invoiceId, requestedBy, messages }) {
        const { id } = await first(
          "INSERT INTO reminders (organization_id, invoice_id, requested_by) VALUES ($1, $2, $3) RETURNING id", [organizationId, invoiceId, requestedBy]);
        const { rows } = await query(
          `INSERT INTO reminder_messages (organization_id, reminder_id, channel, recipient)
           SELECT $1, $2, message.channel, message.recipient FROM unnest($3::text[], $4::text[]) AS message (channel, recipient)
           RETURNING public_id AS "publicId"`,
          [organizationId, id, messages.map(({ channel }) => channel), messages.map(({ recipient }) => recipient)]);
        return rows.map(({ publicId }) => publicId);
      },
    },
    // Lock the invoice before using these.
    checkouts: {
      current: (invoiceId) => first(
        `SELECT ${CHECKOUT} FROM checkout_sessions s
          WHERE s.organization_id = $1 AND s.invoice_id = $2 AND s.status IN ('creating', 'open', 'held')`,
        [organizationId, invoiceId]),
      reserve: ({ invoiceId, amount, currency }) => first(
        `INSERT INTO checkout_sessions AS s (organization_id, invoice_id, amount, currency) VALUES ($1, $2, $3, $4)
         RETURNING ${CHECKOUT}`,
        [organizationId, invoiceId, amount, currency]),
      // Null if it was closed while the provider was answering. The same answer
      // twice is fine: two requests can finish one reservation.
      open: (id, { providerSessionId, redirectUrl, expiresAt }) => first(
        `UPDATE checkout_sessions AS s SET provider_session_id = $3, redirect_url = $4, expires_at = $5,
                status = CASE WHEN s.status = 'creating' THEN 'open' ELSE s.status END, updated_at = now()
          WHERE s.organization_id = $1 AND s.id = $2 AND (s.status = 'creating' OR s.provider_session_id = $3)
          RETURNING ${CHECKOUT}`,
        [organizationId, id, providerSessionId, redirectUrl, expiresAt]),
      async end(id, status) {
        await query(
          `UPDATE checkout_sessions SET status = $3, updated_at = now()
            WHERE organization_id = $1 AND id = $2 AND status IN ('creating', 'open')`,
          [organizationId, id, status]);
      },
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
      // A verified domain also covers its subdomains, so people whose address sits under it
      // (eu.corp.test when corp.test is verified) still sign in through the provider.
      findVerified: (domain) => first(
        `SELECT public_id AS "publicId", domain, status, txt_token AS "txtToken",
                checked_at < now() - interval '7 days' AS "checkDue"
           FROM sso_domains WHERE organization_id = $1 AND ($2 = domain OR $2 LIKE '%.' || domain) AND status = 'verified'
          ORDER BY length(domain) DESC LIMIT 1`,
        [organizationId, domain]),
      setStatus: (domainId, status) => first(
        `UPDATE sso_domains SET status = $3, checked_at = now() WHERE organization_id = $1 AND public_id = $2
         RETURNING public_id AS "publicId", domain, status, txt_token AS "txtToken"`,
        [organizationId, domainId, status]),
    },
  };
}
