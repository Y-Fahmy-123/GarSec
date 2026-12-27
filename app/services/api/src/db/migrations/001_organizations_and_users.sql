-- Organizations and their users, isolated per organization by row-level
-- security (ADR-002). Runs as duebird_migrator, which owns these tables;
-- the API connects as duebird_api and is subject to every policy below.

CREATE SEQUENCE organizations_id_seq AS bigint;

CREATE TABLE organizations (
  id         bigint PRIMARY KEY DEFAULT nextval('organizations_id_seq'),
  public_id  uuid NOT NULL UNIQUE DEFAULT gen_random_uuid(),
  name       text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
ALTER SEQUENCE organizations_id_seq OWNED BY organizations.id;

CREATE TABLE users (
  id               bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  public_id        uuid NOT NULL UNIQUE DEFAULT gen_random_uuid(),
  organization_id  bigint NOT NULL REFERENCES organizations (id),
  -- `sub` in the duebird realm. Credentials live in Keycloak only.
  keycloak_subject text NOT NULL UNIQUE,
  email            text NOT NULL,
  display_name     text NOT NULL,
  role             text NOT NULL CHECK (role IN ('owner')),
  created_at       timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX users_organization_id_idx ON users (organization_id);

-- current_setting is called without missing_ok on purpose: with no organization
-- set, a query fails instead of returning nothing.
ALTER TABLE organizations ENABLE ROW LEVEL SECURITY;
CREATE POLICY organization_isolation ON organizations
  USING (id = current_setting('app.current_org')::bigint)
  WITH CHECK (id = current_setting('app.current_org')::bigint);

ALTER TABLE users ENABLE ROW LEVEL SECURITY;
CREATE POLICY organization_isolation ON users
  USING (organization_id = current_setting('app.current_org')::bigint)
  WITH CHECK (organization_id = current_setting('app.current_org')::bigint);

-- The one lookup that happens before the organization is known: from a verified
-- token's subject to internal IDs, and nothing else. It runs as the table owner,
-- so it works only while FORCE ROW LEVEL SECURITY stays off (spike 1).
CREATE FUNCTION resolve_caller(subject text)
  RETURNS TABLE (organization_id bigint, user_id bigint)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  AS $$ SELECT u.organization_id, u.id FROM public.users u WHERE u.keycloak_subject = subject $$;
REVOKE ALL ON FUNCTION resolve_caller(text) FROM PUBLIC;

GRANT SELECT, INSERT ON organizations, users TO duebird_api;
GRANT USAGE ON SEQUENCE organizations_id_seq TO duebird_api;
GRANT EXECUTE ON FUNCTION resolve_caller(text) TO duebird_api;
