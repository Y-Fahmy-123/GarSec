-- Saved reports (RPT-1), API keys (API-1, API-2) and data exports (API-3). Runs as
-- duebird_migrator.
--
--   duebird_api     saves reports, asks for runs and exports, and keeps API keys
--   duebird_worker  runs reports and exports, one organization at a time
--   duebird_reader  what the worker becomes for their queries: it reads the columns below,
--                   under the same policies as everyone, and writes nothing (SC-RPT-1.2).
--                   Needs deploy/duebird-data/files/12-duebird-reader-role.sql
--
-- As before, each tenant table's policy fails when no organization is set.

-- --- Reports ---

CREATE TABLE reports (
  id              bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  public_id       uuid NOT NULL UNIQUE DEFAULT gen_random_uuid(),
  organization_id bigint NOT NULL REFERENCES organizations (id),
  name            text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 120),
  -- { columns, filters }, as the contract has them. The API checks it when it's saved, and
  -- the worker again when it's used, because it can be months old by then (T-WRK-20).
  definition      jsonb NOT NULL CHECK (jsonb_typeof(definition) = 'object'),
  created_by      bigint NOT NULL REFERENCES users (id),
  created_at      timestamptz NOT NULL DEFAULT now(),
  -- Output from before this moment belongs to an older definition.
  updated_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (organization_id, id)
);

-- One run of a report. The file is reports/{organizations.public_id}/{public_id} in the
-- file store (ADR-011), which deletes it after 90 days.
CREATE TABLE report_runs (
  id              bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  public_id       uuid NOT NULL UNIQUE DEFAULT gen_random_uuid(),
  organization_id bigint NOT NULL REFERENCES organizations (id),
  report_id       bigint NOT NULL,
  -- cancelled: the report was changed before this run finished.
  status          text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'running', 'done', 'failed', 'cancelled')),
  attempts        integer NOT NULL DEFAULT 0,
  next_attempt_at timestamptz NOT NULL DEFAULT now() + interval '1 minute',
  claimed_at      timestamptz,
  requested_at    timestamptz NOT NULL DEFAULT now(),
  finished_at     timestamptz,
  FOREIGN KEY (organization_id, report_id) REFERENCES reports (organization_id, id) ON DELETE CASCADE
);
-- A report has one run in progress at most.
CREATE UNIQUE INDEX report_runs_active_idx ON report_runs (organization_id, report_id) WHERE status IN ('queued', 'running');
CREATE INDEX report_runs_report_idx ON report_runs (organization_id, report_id, requested_at);
CREATE INDEX report_runs_due_idx ON report_runs (next_attempt_at) WHERE status IN ('queued', 'running');

-- --- API keys ---

CREATE TABLE api_keys (
  id              bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  public_id       uuid NOT NULL UNIQUE DEFAULT gen_random_uuid(),
  organization_id bigint NOT NULL REFERENCES organizations (id),
  name            text NOT NULL CHECK (char_length(name) <= 80),
  -- The start of the key, so people can tell which one it is.
  prefix          text NOT NULL,
  -- The key itself is shown once and kept nowhere (SC-API-1.1).
  key_hash        bytea NOT NULL UNIQUE CHECK (octet_length(key_hash) = 32),
  scopes          text[] NOT NULL CHECK (cardinality(scopes) >= 1 AND scopes <@ ARRAY[
    'customers:read', 'customers:write', 'invoices:read', 'invoices:write', 'payments:read', 'refunds:write',
    'attachments:read', 'attachments:write', 'exports:create']),
  created_by      bigint NOT NULL REFERENCES users (id),
  created_at      timestamptz NOT NULL DEFAULT now(),
  last_used_at    timestamptz,
  expires_at      timestamptz,
  revoked_at      timestamptz,
  UNIQUE (organization_id, id)
);
CREATE INDEX api_keys_organization_idx ON api_keys (organization_id, created_at);

-- --- Exports ---

-- An export that someone asked for and the API authorized (SC-X.14). The organization is
-- the one the request was authorized for; the job only names the row (SC-API-3.1). The
-- file is exports/{organizations.public_id}/{public_id}, deleted after 7 days. The rows
-- stay, as a record of who took what.
CREATE TABLE exports (
  id              bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  public_id       uuid NOT NULL UNIQUE DEFAULT gen_random_uuid(),
  organization_id bigint NOT NULL REFERENCES organizations (id),
  dataset         text NOT NULL CHECK (dataset IN ('invoices', 'customers', 'payments')),
  from_date       date,
  to_date         date,
  requested_by    bigint NOT NULL REFERENCES users (id),
  -- Set when it was asked for with an API token.
  api_key_id      bigint,
  status          text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'running', 'done', 'failed')),
  attempts        integer NOT NULL DEFAULT 0,
  next_attempt_at timestamptz NOT NULL DEFAULT now() + interval '1 minute',
  claimed_at      timestamptz,
  requested_at    timestamptz NOT NULL DEFAULT now(),
  finished_at     timestamptz,
  FOREIGN KEY (organization_id, api_key_id) REFERENCES api_keys (organization_id, id)
);
CREATE INDEX exports_organization_idx ON exports (organization_id, requested_at);
CREATE INDEX exports_due_idx ON exports (next_attempt_at) WHERE status IN ('queued', 'running');

DO $$
DECLARE name text;
BEGIN
  FOREACH name IN ARRAY ARRAY['reports', 'report_runs', 'api_keys', 'exports'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', name);
    EXECUTE format('CREATE POLICY organization_isolation ON %I
      USING (organization_id = current_setting(''app.current_org'')::bigint)
      WITH CHECK (organization_id = current_setting(''app.current_org'')::bigint)', name);
  END LOOP;
END $$;

-- --- Lookups from before the organization is known (ADR-002) ---

-- For the exchange of a key for a token. The hash goes in, and never comes out: the API
-- can't read that column.
CREATE FUNCTION check_api_key(key uuid, hash bytea) RETURNS bigint
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
  AS $$ SELECT k.organization_id FROM public.api_keys k
         WHERE k.public_id = key AND k.key_hash = hash AND k.revoked_at IS NULL AND (k.expires_at IS NULL OR k.expires_at > now()) $$;
-- For every request with a token: null once its key is revoked or expired.
CREATE FUNCTION resolve_api_key(key uuid) RETURNS bigint
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
  AS $$ SELECT k.organization_id FROM public.api_keys k
         WHERE k.public_id = key AND k.revoked_at IS NULL AND (k.expires_at IS NULL OR k.expires_at > now()) $$;

CREATE FUNCTION resolve_report_run(run uuid) RETURNS bigint
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
  AS $$ SELECT r.organization_id FROM public.report_runs r WHERE r.public_id = run $$;
CREATE FUNCTION resolve_export(export uuid) RETURNS bigint
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
  AS $$ SELECT e.organization_id FROM public.exports e WHERE e.public_id = export $$;

-- Like take_due_invoice_sends in 005.
CREATE FUNCTION take_due_report_runs(at_most integer) RETURNS SETOF uuid
  LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
  AS $$
    UPDATE public.report_runs SET next_attempt_at = now() + interval '10 minutes'
     WHERE id IN (SELECT r.id FROM public.report_runs r WHERE r.status IN ('queued', 'running') AND r.next_attempt_at <= now()
                   ORDER BY r.next_attempt_at LIMIT at_most FOR UPDATE SKIP LOCKED)
    RETURNING public_id $$;
CREATE FUNCTION take_due_exports(at_most integer) RETURNS SETOF uuid
  LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
  AS $$
    UPDATE public.exports SET next_attempt_at = now() + interval '10 minutes'
     WHERE id IN (SELECT e.id FROM public.exports e WHERE e.status IN ('queued', 'running') AND e.next_attempt_at <= now()
                   ORDER BY e.next_attempt_at LIMIT at_most FOR UPDATE SKIP LOCKED)
    RETURNING public_id $$;

-- The nightly runs: one for each report that has had none today (UTC). The worker can't
-- add a run itself, and two schedulers at once still make one. A report that someone is
-- changing right now is left for the next look. Runs whose file is gone are forgotten.
CREATE FUNCTION plan_report_runs(at_most integer) RETURNS SETOF uuid
  LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
  AS $$
    DELETE FROM public.report_runs WHERE requested_at < now() - interval '90 days';
    INSERT INTO public.report_runs AS n (organization_id, report_id)
      SELECT r.organization_id, r.id FROM public.reports r
       WHERE NOT EXISTS (SELECT 1 FROM public.report_runs o WHERE o.organization_id = r.organization_id AND o.report_id = r.id
               AND (o.status IN ('queued', 'running') OR o.requested_at >= date_trunc('day', now(), 'UTC')))
       ORDER BY r.id LIMIT at_most FOR UPDATE OF r SKIP LOCKED
      ON CONFLICT DO NOTHING
      RETURNING n.public_id $$;

-- --- Rights ---

REVOKE ALL ON FUNCTION check_api_key(uuid, bytea), resolve_api_key(uuid), resolve_report_run(uuid), resolve_export(uuid),
  take_due_report_runs(integer), take_due_exports(integer), plan_report_runs(integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION check_api_key(uuid, bytea), resolve_api_key(uuid) TO duebird_api;
GRANT EXECUTE ON FUNCTION resolve_report_run(uuid), resolve_export(uuid), take_due_report_runs(integer), take_due_exports(integer),
  plan_report_runs(integer) TO duebird_worker;

GRANT SELECT, DELETE ON reports TO duebird_api;
GRANT INSERT (organization_id, name, definition, created_by) ON reports TO duebird_api;
GRANT UPDATE (name, definition, updated_at) ON reports TO duebird_api;
GRANT SELECT ON report_runs TO duebird_api;
GRANT INSERT (organization_id, report_id) ON report_runs TO duebird_api;
GRANT UPDATE (status, finished_at) ON report_runs TO duebird_api;

-- Everything but the hash.
GRANT SELECT (id, public_id, organization_id, name, prefix, scopes, created_by, created_at, last_used_at, expires_at, revoked_at) ON api_keys TO duebird_api;
GRANT INSERT (organization_id, name, prefix, key_hash, scopes, created_by, expires_at) ON api_keys TO duebird_api;
GRANT UPDATE (last_used_at, revoked_at) ON api_keys TO duebird_api;

GRANT SELECT ON exports TO duebird_api;
GRANT INSERT (organization_id, dataset, from_date, to_date, requested_by, api_key_id) ON exports TO duebird_api;

GRANT SELECT (id, organization_id, definition) ON reports TO duebird_worker;
GRANT SELECT ON report_runs, exports TO duebird_worker;
GRANT UPDATE (status, attempts, next_attempt_at, claimed_at, finished_at) ON report_runs, exports TO duebird_worker;

-- What a report or an export can hold.
GRANT SELECT (id, public_id, organization_id, name, email, phone, address, tax_id, credit_balance, created_at) ON customers TO duebird_reader;
GRANT SELECT (id, public_id, organization_id, number, customer_id, customer_name, customer_tax_id, status, issued_at, currency, subtotal, tax, total,
  amount_paid, amount_credited, due_date, notes, created_at) ON invoices TO duebird_reader;
GRANT SELECT (id, public_id, organization_id, invoice_id, amount, currency, status, created_at) ON payments TO duebird_reader;
GRANT SELECT (organization_id, payment_id, amount, status) ON refunds TO duebird_reader;
