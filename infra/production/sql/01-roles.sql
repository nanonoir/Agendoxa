-- Agendoxa production roles (OPS-01). Run as the database bootstrap/owner role
-- with psql, never as an application credential:
--
--   psql -v ON_ERROR_STOP=1 -f 01-roles.sql
--
-- Passwords are read from the psql process environment (\getenv), never from
-- arguments or this file. Idempotent: existing roles keep their attributes and
-- get their password reset to the provided value.
--
-- Role                      | Purpose
-- --------------------------+-------------------------------------------------
-- agendoxa_migrator         | Drizzle migrations; owns public business objects
-- agendoxa_jobs_migrator    | pg-boss schema migrations (jobs:migrate)
-- agendoxa_agent_migrator   | LangGraph checkpoint schema (agent:provision-checkpoints)
-- agendoxa_runtime          | NestJS API runtime (business DML, pg-boss DML)
-- agendoxa_agent_runtime    | Checkpoint DML only (no business access)
-- agendoxa_maintenance      | Idempotency purge (column-scoped)
-- agendoxa_console          | Operator console (table/column-scoped)

\set ON_ERROR_STOP on

\getenv migrator_password DRIZZLE_PASSWORD
\getenv jobs_password JOBS_PASSWORD
\getenv runtime_password RUNTIME_PASSWORD
\getenv agent_migrator_password AGENT_MIGRATOR_PASSWORD
\getenv agent_runtime_password AGENT_RUNTIME_PASSWORD
\getenv maintenance_password MAINTENANCE_PASSWORD
\getenv console_password CONSOLE_PASSWORD

SELECT format('CREATE ROLE %I LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS NOINHERIT', name)
FROM unnest(ARRAY[
  'agendoxa_migrator', 'agendoxa_jobs_migrator', 'agendoxa_agent_migrator',
  'agendoxa_runtime', 'agendoxa_agent_runtime', 'agendoxa_maintenance',
  'agendoxa_console'
]) AS name
WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = name)
\gexec

ALTER ROLE agendoxa_migrator PASSWORD :'migrator_password';
ALTER ROLE agendoxa_jobs_migrator PASSWORD :'jobs_password';
ALTER ROLE agendoxa_runtime PASSWORD :'runtime_password';
ALTER ROLE agendoxa_agent_migrator PASSWORD :'agent_migrator_password';
ALTER ROLE agendoxa_agent_runtime PASSWORD :'agent_runtime_password';
ALTER ROLE agendoxa_maintenance PASSWORD :'maintenance_password';
ALTER ROLE agendoxa_console PASSWORD :'console_password';

-- Bound runaway sessions of the long-lived and maintenance principals.
ALTER ROLE agendoxa_runtime SET statement_timeout = '30s';
ALTER ROLE agendoxa_runtime SET idle_in_transaction_session_timeout = '60s';
ALTER ROLE agendoxa_maintenance SET idle_in_transaction_session_timeout = '60s';
ALTER ROLE agendoxa_console SET idle_in_transaction_session_timeout = '120s';

-- Database: nothing for PUBLIC; CONNECT per principal; CREATE only for the
-- three schema owners (public objects, pgboss, agent_checkpoints).
SELECT format('REVOKE ALL ON DATABASE %I FROM PUBLIC', current_database()) \gexec
SELECT format('GRANT CONNECT ON DATABASE %I TO %s', current_database(),
  'agendoxa_migrator, agendoxa_jobs_migrator, agendoxa_agent_migrator, agendoxa_runtime, agendoxa_agent_runtime, agendoxa_maintenance, agendoxa_console') \gexec
SELECT format('GRANT CREATE ON DATABASE %I TO %s', current_database(),
  'agendoxa_migrator, agendoxa_jobs_migrator, agendoxa_agent_migrator') \gexec
SELECT format('REVOKE CREATE, TEMPORARY ON DATABASE %I FROM %s', current_database(),
  'agendoxa_runtime, agendoxa_agent_runtime, agendoxa_maintenance, agendoxa_console') \gexec

-- Schema public: the migrator creates business objects; the runtime, the
-- maintenance and console principals only resolve names. The checkpoint
-- runtime has no access to public at all.
REVOKE ALL ON SCHEMA public FROM PUBLIC;
GRANT USAGE, CREATE ON SCHEMA public TO agendoxa_migrator;
GRANT USAGE ON SCHEMA public TO agendoxa_runtime, agendoxa_maintenance, agendoxa_console;
REVOKE CREATE ON SCHEMA public FROM agendoxa_runtime, agendoxa_maintenance, agendoxa_console, agendoxa_jobs_migrator, agendoxa_agent_migrator;
REVOKE ALL ON SCHEMA public FROM agendoxa_agent_runtime, agendoxa_jobs_migrator, agendoxa_agent_migrator;
