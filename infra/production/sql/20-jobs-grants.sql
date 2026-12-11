-- pg-boss runtime grants (ARCHITECTURE.md "Provision and start", step 4).
-- Run as agendoxa_jobs_migrator (owner of the pgboss schema) after every
-- `jobs:migrate`, including pg-boss upgrades:
--
--   psql -v ON_ERROR_STOP=1 -f 20-jobs-grants.sql
--
-- The schema name is fixed to the default `pgboss` (PGBOSS_SCHEMA).

\set ON_ERROR_STOP on

REVOKE ALL ON SCHEMA pgboss FROM PUBLIC;
GRANT USAGE ON SCHEMA pgboss TO agendoxa_runtime;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA pgboss TO agendoxa_runtime;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA pgboss TO agendoxa_runtime;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA pgboss TO agendoxa_runtime;
