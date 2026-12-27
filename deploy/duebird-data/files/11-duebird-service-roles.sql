-- The roles sprint 3 adds, each for one process or handler (docs/02-design/
-- architecture.md, "Database roles"). Run like 10-duebird-roles.sql: once, on an
-- empty data directory. For a database that already exists, deploy/README.md
-- says how to run this file by hand. Migration 005 needs these roles.
\getenv worker_password DB_WORKER_PASSWORD
\getenv recon_password DB_RECON_PASSWORD
\getenv payments_password DB_PAYMENTS_PASSWORD

-- worker-general. Row-level security applies, one organization at a time.
CREATE ROLE duebird_worker LOGIN NOSUPERUSER NOBYPASSRLS PASSWORD :'worker_password';
-- worker-money. Reads payments across organizations, through its own policies.
CREATE ROLE duebird_recon LOGIN NOSUPERUSER NOBYPASSRLS PASSWORD :'recon_password';
-- The API's payment event handler, and the only role that records a payment.
CREATE ROLE duebird_payments LOGIN NOSUPERUSER NOBYPASSRLS PASSWORD :'payments_password';

GRANT CONNECT ON DATABASE :DBNAME TO duebird_worker, duebird_recon, duebird_payments;
GRANT USAGE ON SCHEMA public TO duebird_worker, duebird_recon, duebird_payments;
