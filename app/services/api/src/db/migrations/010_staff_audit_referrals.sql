-- The staff back office and what it leaves behind (ADM-1 to ADM-3, ORG-5), and plans and
-- referrals (REF-1). Runs as duebird_migrator.
--
-- As before, each tenant table's policy fails when no organization is set. Staff look
-- across organizations through the functions below only, and each of those writes down who
-- looked, in the same step (T-STF-03, T-STF-13).

-- --- Audit log ---

-- What staff did, for the organization's owners to read. Members' own actions are log
-- lines so far.
CREATE TABLE audit_events (
  id              bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  public_id       uuid NOT NULL UNIQUE DEFAULT gen_random_uuid(),
  -- Empty for what concerns no single one, such as a search.
  organization_id bigint REFERENCES organizations (id),
  at              timestamptz NOT NULL DEFAULT now(),
  event           text NOT NULL CHECK (event ~ '^[a-z_]+\.[a-z_]+$'),
  -- Always who really acted (SC-ORG-5.2): `sub` in the duebird-staff realm, and the name
  -- as it was then.
  staff_id        uuid NOT NULL,
  staff_name      text NOT NULL,
  -- The user whose view it was. Then there is always a reason (SC-ADM-2.2).
  on_behalf_of    bigint REFERENCES users (id),
  reason          text CHECK (char_length(reason) BETWEEN 10 AND 500),
  -- The operation, and the ID of what it was about.
  target          text,
  ip              text NOT NULL,
  request_id      uuid NOT NULL,
  CHECK ((on_behalf_of IS NULL) = (reason IS NULL)),
  CHECK (organization_id IS NOT NULL OR event IN ('admin.org_search', 'admin.jobs_viewed'))
);
CREATE INDEX audit_events_organization_idx ON audit_events (organization_id, id);
ALTER TABLE audit_events ENABLE ROW LEVEL SECURITY;
CREATE POLICY organization_isolation ON audit_events
  USING (organization_id = current_setting('app.current_org')::bigint)
  WITH CHECK (organization_id = current_setting('app.current_org')::bigint);

-- Finds organizations by name or ID. Never by person: no staff tool follows someone from
-- one organization to another (privacy-review.md).
CREATE FUNCTION staff_search_organizations(wanted text, staff uuid, staff_name text, client_ip text, request uuid)
  RETURNS TABLE (public_id uuid, name text, created_at timestamptz)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
  AS $$
BEGIN
  INSERT INTO public.audit_events (event, staff_id, staff_name, target, ip, request_id)
    VALUES ('admin.org_search', staff, staff_search_organizations.staff_name, wanted, client_ip, request);
  RETURN QUERY SELECT o.public_id, o.name, o.created_at FROM public.organizations o
    WHERE strpos(lower(o.name), lower(wanted)) > 0 OR o.public_id::text = lower(wanted) ORDER BY o.id LIMIT 50;
END $$;

-- For staff who name an organization. Everything else then happens inside it.
CREATE FUNCTION resolve_organization(org uuid) RETURNS bigint
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
  AS $$ SELECT o.id FROM public.organizations o WHERE o.public_id = org $$;

-- Background jobs that are waiting or have failed, for whoever is on call (ADM-3). It
-- reads the rows that jobs work from, so there are no arguments to show and nothing to
-- stop or start. `error` holds one of our own words (SC-ADM-3.3).
CREATE FUNCTION staff_list_jobs(staff uuid, staff_name text, client_ip text, request uuid)
  RETURNS TABLE (job text, job_id uuid, status text, attempts integer, error text, requested_at timestamptz)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
  AS $$
BEGIN
  INSERT INTO public.audit_events (event, staff_id, staff_name, ip, request_id)
    VALUES ('admin.jobs_viewed', staff, staff_list_jobs.staff_name, client_ip, request);
  RETURN QUERY SELECT j.* FROM (
      SELECT 'send_invoice', s.public_id, s.status, s.attempts, s.error, s.requested_at FROM public.invoice_sends s
      UNION ALL SELECT 'render_pdf', p.public_id, p.status, p.attempts, NULL, p.requested_at FROM public.invoice_pdfs p
      UNION ALL SELECT 'refund', r.public_id, r.status, r.attempts, NULL, r.requested_at FROM public.refunds r
      UNION ALL SELECT 'send_reminder', m.public_id, m.status, m.attempts, m.error, m.requested_at FROM public.reminder_messages m
      UNION ALL SELECT 'deliver_webhook', d.public_id, d.status, d.attempts, d.last_error, d.created_at FROM public.webhook_deliveries d
      UNION ALL SELECT 'run_report', n.public_id, n.status, n.attempts, NULL, n.requested_at FROM public.report_runs n
      UNION ALL SELECT 'run_export', e.public_id, e.status, e.attempts, NULL, e.requested_at FROM public.exports e
    ) AS j (job, job_id, status, attempts, error, requested_at)
    WHERE j.status IN ('queued', 'pending', 'sending', 'running') OR j.status = 'failed' AND j.requested_at > now() - interval '7 days'
    ORDER BY j.requested_at DESC LIMIT 100;
END $$;

-- --- Plans and referrals ---

ALTER TABLE organizations
  ADD COLUMN plan text NOT NULL DEFAULT 'starter' CHECK (plan IN ('starter', 'business')),
  -- What Duebird owes the organization, in minor units. There is no charging in v1.0.
  ADD COLUMN credit_balance bigint NOT NULL DEFAULT 0 CHECK (credit_balance BETWEEN 0 AND 100000000000),
  -- 48 random bits. It's no secret, but nobody should find the others by counting.
  ADD COLUMN referral_code text NOT NULL UNIQUE DEFAULT upper(left(replace(gen_random_uuid()::text, '-', ''), 12));

-- Each organization can earn its referrer credit once.
CREATE TABLE referrals (
  id                       bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  -- The one that referred, and gets the credit.
  organization_id          bigint NOT NULL REFERENCES organizations (id),
  referred_organization_id bigint NOT NULL UNIQUE REFERENCES organizations (id),
  credit_amount            bigint NOT NULL CHECK (credit_amount > 0),
  credited_at              timestamptz NOT NULL DEFAULT now(),
  CHECK (organization_id <> referred_organization_id)
);
CREATE INDEX referrals_organization_idx ON referrals (organization_id);
ALTER TABLE referrals ENABLE ROW LEVEL SECURITY;
CREATE POLICY organization_isolation ON referrals
  USING (organization_id = current_setting('app.current_org')::bigint)
  WITH CHECK (organization_id = current_setting('app.current_org')::bigint);

-- When the referred organization sends its first invoice (REF-1), in the transaction that
-- issues it. No service can write credit or referrals itself. That someone can refer
-- organizations of their own is RA-005, an accepted risk, and no oversight.
CREATE FUNCTION credit_referral() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  credit constant bigint := 1000; -- USD 10.00
  referrer bigint;
BEGIN
  INSERT INTO public.referrals AS r (organization_id, referred_organization_id, credit_amount)
    SELECT by_code.id, o.id, credit FROM public.organizations o JOIN public.organizations by_code ON by_code.referral_code = o.referred_by_code
     WHERE o.id = NEW.organization_id AND by_code.id <> o.id
    ON CONFLICT DO NOTHING RETURNING r.organization_id INTO referrer;
  IF referrer IS NOT NULL THEN
    UPDATE public.organizations o SET credit_balance = least(o.credit_balance + credit, 100000000000) WHERE o.id = referrer;
  END IF;
  RETURN NULL;
END $$;
CREATE TRIGGER credit_referral AFTER UPDATE OF status ON invoices FOR EACH ROW
  WHEN (OLD.status = 'draft' AND NEW.status = 'sent') EXECUTE FUNCTION credit_referral();

-- --- Rights ---

REVOKE ALL ON FUNCTION staff_search_organizations(text, uuid, text, text, uuid), resolve_organization(uuid), staff_list_jobs(uuid, text, text, uuid),
  credit_referral() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION staff_search_organizations(text, uuid, text, text, uuid), resolve_organization(uuid), staff_list_jobs(uuid, text, text, uuid) TO duebird_api;

-- Adding and reading, never changing or deleting (SC-ORG-5.1).
GRANT SELECT ON audit_events TO duebird_api;
GRANT INSERT (organization_id, event, staff_id, staff_name, on_behalf_of, reason, target, ip, request_id) ON audit_events TO duebird_api;

GRANT SELECT ON referrals TO duebird_api;
-- Until now the API could fill in every column of a new organization. Not its credit.
REVOKE INSERT ON organizations FROM duebird_api;
GRANT INSERT (id, name, referred_by_code) ON organizations TO duebird_api;
