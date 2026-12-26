-- Creates Duebird's database roles (docs/02-design/architecture.md, "Database
-- roles"). Run once per database, by the server's administrator, with psql 15+:
--
--   DB_PASSWORD=... DB_MIGRATOR_PASSWORD=... psql -v ON_ERROR_STOP=1 -d duebird -f roles.sql
--
-- Keycloak needs its own database and role; neither role here may reach it (T-IDN-23).
\getenv api_password DB_PASSWORD
\getenv migrator_password DB_MIGRATOR_PASSWORD

-- Owns the tables, so row-level security doesn't apply to it. Migrations only.
CREATE ROLE duebird_migrator LOGIN NOSUPERUSER NOBYPASSRLS PASSWORD :'migrator_password';
-- What the API connects as.
CREATE ROLE duebird_api LOGIN NOSUPERUSER NOBYPASSRLS PASSWORD :'api_password';

REVOKE ALL ON DATABASE :DBNAME FROM PUBLIC;
GRANT CONNECT ON DATABASE :DBNAME TO duebird_migrator, duebird_api;
REVOKE ALL ON SCHEMA public FROM PUBLIC;
GRANT USAGE, CREATE ON SCHEMA public TO duebird_migrator;
GRANT USAGE ON SCHEMA public TO duebird_api;
