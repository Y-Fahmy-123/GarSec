-- People can belong to several organizations, each with its own role (ORG-2,
-- ORG-4). Adds memberships, invites, two-step signup and single sign-on. Runs as
-- duebird_migrator. As in 001, every tenant table has a policy that fails when no
-- organization is set.

CREATE TABLE memberships (
  id              bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  public_id       uuid NOT NULL UNIQUE DEFAULT gen_random_uuid(),
  organization_id bigint NOT NULL REFERENCES organizations (id),
  user_id         bigint NOT NULL REFERENCES users (id),
  role            text NOT NULL CHECK (role IN ('owner', 'accountant', 'viewer')),
  status          text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'removed')),
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (organization_id, user_id)
);
CREATE INDEX memberships_user_id_idx ON memberships (user_id);

INSERT INTO memberships (organization_id, user_id, role, created_at)
  SELECT organization_id, id, role, created_at FROM users;

ALTER TABLE memberships ENABLE ROW LEVEL SECURITY;
CREATE POLICY organization_isolation ON memberships
  USING (organization_id = current_setting('app.current_org')::bigint)
  WITH CHECK (organization_id = current_setting('app.current_org')::bigint);

-- One row per person. An organization sees the people who are, or were, in it.
DROP POLICY organization_isolation ON users;
ALTER TABLE users
  DROP COLUMN organization_id,
  DROP COLUMN role,
  -- Empty for a person who only signs in through an organization's provider.
  ALTER COLUMN keycloak_subject DROP NOT NULL,
  -- Sign-ins from before this moment no longer count (SC-ORG-3.2).
  ADD COLUMN sessions_ended_at timestamptz;
CREATE POLICY organization_isolation ON users
  USING (EXISTS (
    SELECT 1 FROM memberships m
     WHERE m.user_id = users.id AND m.organization_id = current_setting('app.current_org')::bigint));

ALTER TABLE organizations ADD COLUMN referred_by_code text;

CREATE TABLE invites (
  id              bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  public_id       uuid NOT NULL UNIQUE DEFAULT gen_random_uuid(),
  organization_id bigint NOT NULL REFERENCES organizations (id),
  email           text NOT NULL,
  role            text NOT NULL CHECK (role IN ('owner', 'accountant', 'viewer')),
  token_hash      bytea NOT NULL UNIQUE,
  invited_by      bigint NOT NULL REFERENCES users (id),
  created_at      timestamptz NOT NULL DEFAULT now(),
  expires_at      timestamptz NOT NULL,
  accepted_at     timestamptz
);
CREATE INDEX invites_organization_id_idx ON invites (organization_id);
ALTER TABLE invites ENABLE ROW LEVEL SECURITY;
CREATE POLICY organization_isolation ON invites
  USING (organization_id = current_setting('app.current_org')::bigint)
  WITH CHECK (organization_id = current_setting('app.current_org')::bigint);

-- One provider for each organization. Its client secret is in Keycloak only.
CREATE TABLE sso_configs (
  organization_id bigint PRIMARY KEY REFERENCES organizations (id),
  protocol        text NOT NULL CHECK (protocol IN ('oidc', 'saml')),
  issuer          text NOT NULL,
  client_id       text,
  enforced        boolean NOT NULL DEFAULT false,
  -- New whenever the issuer changes, so that a new provider can't reuse the
  -- subject IDs of the old one.
  version         uuid NOT NULL,
  updated_at      timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE sso_configs ENABLE ROW LEVEL SECURITY;
CREATE POLICY organization_isolation ON sso_configs
  USING (organization_id = current_setting('app.current_org')::bigint)
  WITH CHECK (organization_id = current_setting('app.current_org')::bigint);

CREATE TABLE sso_domains (
  id              bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  public_id       uuid NOT NULL UNIQUE DEFAULT gen_random_uuid(),
  organization_id bigint NOT NULL REFERENCES organizations (id),
  domain          text NOT NULL CHECK (domain = lower(domain)),
  txt_token       text NOT NULL,
  status          text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'verified')),
  checked_at      timestamptz,
  UNIQUE (organization_id, domain)
);
-- One organization at a time can hold a domain (SC-SSO-1.5).
CREATE UNIQUE INDEX sso_domains_verified_idx ON sso_domains (domain) WHERE status = 'verified';
ALTER TABLE sso_domains ENABLE ROW LEVEL SECURITY;
CREATE POLICY organization_isolation ON sso_domains
  USING (organization_id = current_setting('app.current_org')::bigint)
  WITH CHECK (organization_id = current_setting('app.current_org')::bigint);

-- Who signs in through an organization's provider. Good in that organization
-- only, and never a link to the person's own account (spike 4).
CREATE TABLE user_identities (
  id              bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  organization_id bigint NOT NULL REFERENCES organizations (id),
  user_id         bigint NOT NULL REFERENCES users (id),
  -- `sub` in the duebird-sso realm, which has one account for each provider and subject ID.
  subject         text NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (organization_id, subject)
);
ALTER TABLE user_identities ENABLE ROW LEVEL SECURITY;
CREATE POLICY organization_isolation ON user_identities
  USING (organization_id = current_setting('app.current_org')::bigint)
  WITH CHECK (organization_id = current_setting('app.current_org')::bigint);

-- Signups waiting for their email to be verified. They have no organization yet,
-- so nobody reads the table: the API goes through the functions below.
CREATE TABLE signups (
  id                bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  token_hash        bytea NOT NULL UNIQUE,
  email             text NOT NULL,
  organization_name text NOT NULL,
  referral_code     text,
  expires_at        timestamptz NOT NULL
);
ALTER TABLE signups ENABLE ROW LEVEL SECURITY;
CREATE POLICY no_direct_access ON signups USING (false);

-- Lookups from before the organization is known (ADR-002). They run as the
-- table owner, so each does one thing and returns no more than it must.

DROP FUNCTION resolve_caller(text);

-- A direct sign-in: the person, and each organization it opens. An organization
-- that enforces single sign-on is left out for people in its verified domains
-- (SC-SSO-1.6). One row with no organization if none is left.
CREATE FUNCTION resolve_caller(caller_subject text)
  RETURNS TABLE (user_id bigint, user_public_id uuid, email text, display_name text, sessions_ended_at timestamptz,
                 organization_id bigint, organization_public_id uuid, organization_name text, role text)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
  AS $$
    SELECT u.id, u.public_id, u.email, u.display_name, u.sessions_ended_at, o.id, o.public_id, o.name, m.role
      FROM public.users u
      LEFT JOIN public.memberships m ON m.user_id = u.id AND m.status = 'active' AND NOT EXISTS (
        SELECT 1 FROM public.sso_configs c JOIN public.sso_domains d ON d.organization_id = c.organization_id
         WHERE c.organization_id = m.organization_id AND c.enforced
           AND d.status = 'verified' AND d.domain = lower(split_part(u.email, '@', 2)))
      LEFT JOIN public.organizations o ON o.id = m.organization_id
     WHERE u.keycloak_subject = caller_subject
     ORDER BY o.id $$;

-- The organization that a provider in the duebird-sso realm belongs to.
CREATE FUNCTION resolve_sso_organization(public_id uuid) RETURNS bigint
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
  AS $$ SELECT o.id FROM public.organizations o JOIN public.sso_configs c ON c.organization_id = o.id
         WHERE o.public_id = resolve_sso_organization.public_id $$;

CREATE FUNCTION resolve_invite(hash bytea) RETURNS bigint
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
  AS $$ SELECT i.organization_id FROM public.invites i WHERE i.token_hash = hash $$;

-- Creates the person, or finds them by their account. Without an account
-- (single sign-on only) it's always a new person.
CREATE FUNCTION register_user(subject text, user_email text, name text) RETURNS bigint
  LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
  AS $$
    INSERT INTO public.users (keycloak_subject, email, display_name) VALUES (subject, user_email, name)
    ON CONFLICT (keycloak_subject) DO UPDATE SET email = EXCLUDED.email
    RETURNING id $$;

CREATE FUNCTION start_signup(hash bytea, signup_email text, name text, referral text, lifetime interval) RETURNS void
  LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
  AS $$
    DELETE FROM public.signups WHERE expires_at < now();
    INSERT INTO public.signups (token_hash, email, organization_name, referral_code, expires_at)
      VALUES (hash, signup_email, name, referral, now() + lifetime) $$;

CREATE FUNCTION find_signup(hash bytea) RETURNS text
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
  AS $$ SELECT s.email FROM public.signups s WHERE s.token_hash = hash AND s.expires_at > now() $$;

-- Deleting the row is what makes the token single use, also for two requests at once.
CREATE FUNCTION use_signup(hash bytea) RETURNS TABLE (organization_name text, referral_code text)
  LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
  AS $$ DELETE FROM public.signups s WHERE s.token_hash = hash AND s.expires_at > now()
        RETURNING s.organization_name, s.referral_code $$;

REVOKE ALL ON FUNCTION resolve_caller(text), resolve_sso_organization(uuid), resolve_invite(bytea),
  register_user(text, text, text), start_signup(bytea, text, text, text, interval), find_signup(bytea), use_signup(bytea) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION resolve_caller(text), resolve_sso_organization(uuid), resolve_invite(bytea),
  register_user(text, text, text), start_signup(bytea, text, text, text, interval), find_signup(bytea), use_signup(bytea) TO duebird_api;

REVOKE INSERT ON users FROM duebird_api;
GRANT UPDATE (sessions_ended_at) ON users TO duebird_api;
GRANT SELECT, INSERT, UPDATE ON memberships, sso_configs, sso_domains TO duebird_api;
GRANT SELECT, INSERT, UPDATE, DELETE ON invites TO duebird_api;
GRANT SELECT, INSERT, DELETE ON user_identities TO duebird_api;
