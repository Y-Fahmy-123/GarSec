CREATE ROLE duebird_migrator NOLOGIN;
CREATE ROLE duebird_api      LOGIN PASSWORD 'api-spike-pw';
CREATE ROLE duebird_worker   LOGIN PASSWORD 'worker-spike-pw';
CREATE ROLE unsafe_worker    LOGIN PASSWORD 'unsafe-spike-pw' BYPASSRLS;   -- CONTROL
GRANT CREATE ON SCHEMA public TO duebird_migrator;
REVOKE ALL ON SCHEMA public FROM PUBLIC;
GRANT USAGE ON SCHEMA public TO duebird_api, duebird_worker, unsafe_worker, duebird_migrator;
SET ROLE duebird_migrator;

CREATE TABLE organizations (id bigint PRIMARY KEY, public_id uuid NOT NULL DEFAULT gen_random_uuid(), name text NOT NULL);
CREATE TABLE invoices (id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, org_id bigint NOT NULL REFERENCES organizations,
  status text NOT NULL, due_date date NOT NULL, total bigint NOT NULL);
CREATE TABLE pay_tokens (token_hash bytea PRIMARY KEY, org_id bigint NOT NULL, invoice_id bigint NOT NULL);

-- Uneven spread: a few large tenants, many small ones.
INSERT INTO organizations(id, name) SELECT g, 'org ' || g FROM generate_series(1, 1000) g;
INSERT INTO invoices(org_id, status, due_date, total)
  SELECT 1 + floor(1000 * power(random(), 3))::bigint, (ARRAY['draft','sent','paid','sent'])[1 + g % 4],
         current_date - (g % 120), 1000 + g % 90000 FROM generate_series(1, 200000) g;
CREATE INDEX ON invoices (org_id, status, due_date);
INSERT INTO pay_tokens SELECT sha256(('token-' || id)::bytea), org_id, id FROM invoices WHERE id <= 1000;

ALTER TABLE invoices   ENABLE ROW LEVEL SECURITY;
ALTER TABLE pay_tokens ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant ON invoices   USING (org_id = current_setting('app.current_org')::bigint);
CREATE POLICY tenant ON pay_tokens USING (org_id = current_setting('app.current_org')::bigint);
GRANT SELECT, INSERT, UPDATE ON invoices, pay_tokens TO duebird_api, duebird_worker, unsafe_worker;
GRANT SELECT ON organizations TO duebird_worker, unsafe_worker;

-- The only way to go from a token to its organization before the organization is known.
CREATE FUNCTION resolve_pay_token(h bytea) RETURNS TABLE (org_id bigint, invoice_id bigint)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
  AS $$ SELECT t.org_id, t.invoice_id FROM public.pay_tokens t WHERE t.token_hash = h $$;
REVOKE EXECUTE ON FUNCTION resolve_pay_token(bytea) FROM PUBLIC;
GRANT  EXECUTE ON FUNCTION resolve_pay_token(bytea) TO duebird_api;
RESET ROLE;
ANALYZE;
