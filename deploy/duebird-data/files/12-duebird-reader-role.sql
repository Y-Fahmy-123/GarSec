-- The role that sprint 7 adds. Reports and exports run as it: worker-general takes it on
-- for one transaction, reads one organization's rows, and can write nothing (SC-RPT-1.2).
-- What else the worker does can't read customers' addresses. It can't log in, so it has no
-- password. Run like 11-duebird-service-roles.sql, and before migration 009.
CREATE ROLE duebird_reader NOLOGIN NOSUPERUSER NOBYPASSRLS;
GRANT duebird_reader TO duebird_worker WITH INHERIT FALSE, SET TRUE;
GRANT USAGE ON SCHEMA public TO duebird_reader;
