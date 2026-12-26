-- Creates Duebird's database roles (docs/02-design/architecture.md, "Database
-- roles"). PostgreSQL's image runs it once, on an empty data directory, in the
-- cluster and in app/compose.yaml. Keycloak's role is in 20-keycloak-database.sql.
\getenv api_password DB_PASSWORD
\getenv migrator_password DB_MIGRATOR_PASSWORD

-- Owns the tables, so row-level security doesn't apply to it. Migrations only.
CREATE ROLE duebird_migrator LOGIN NOSUPERUSER NOBYPASSRLS PASSWORD :'migrator_password';
-- What the API connects as.
CREATE ROLE duebird_api LOGIN NOSUPERUSER NOBYPASSRLS PASSWORD :'api_password';

REVOKE ALL ON DATABASE :DBNAME FROM PUBLIC;
GRANT CONNECT ON DATABASE :DBNAME TO duebird_migrator, duebird_api;
REVOKE ALL ON SCHEMA public FROM PUBLIC;
ALTER SCHEMA public OWNER TO duebird_migrator;
GRANT USAGE ON SCHEMA public TO duebird_api;
