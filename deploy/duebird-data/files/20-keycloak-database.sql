-- Keycloak's own database and role on the same server. No Duebird role can
-- connect to it, and it can't connect to Duebird's (T-IDN-23, DT-08).
\getenv keycloak_password KEYCLOAK_DB_PASSWORD

CREATE ROLE keycloak LOGIN NOSUPERUSER NOBYPASSRLS PASSWORD :'keycloak_password';
CREATE DATABASE keycloak OWNER keycloak;
REVOKE ALL ON DATABASE keycloak FROM PUBLIC;
