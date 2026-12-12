-- Business-object grants (OPS-01). Run as agendoxa_migrator (owner of the
-- objects created by the Drizzle migrations) after every `db-migrate`:
--
--   psql -v ON_ERROR_STOP=1 -f 10-app-grants.sql
--
-- Idempotent. New tables added by later migrations are covered by re-running
-- it as part of each release; no default privileges are installed, so a new
-- table is never exposed before the release step reviews it.

\set ON_ERROR_STOP on

-- API runtime: DML on business tables and sequences in public. No DDL,
-- TRUNCATE, REFERENCES, TRIGGER or ownership. Append-only and history
-- safeguards stay enforced by the triggers and constraints in the migrations.
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO agendoxa_runtime;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO agendoxa_runtime;
REVOKE TRUNCATE, REFERENCES, TRIGGER ON ALL TABLES IN SCHEMA public FROM agendoxa_runtime;

-- The Drizzle journal stays private to the migrator.
REVOKE ALL ON SCHEMA drizzle FROM PUBLIC;

-- Idempotency purge (backend-module-reference, TD-09): read the key columns,
-- lock rows through an UPDATE privilege on expires_at, delete expired rows.
REVOKE ALL ON TABLE http_idempotency_records FROM agendoxa_maintenance;
GRANT SELECT (tenant_id, user_id, operation, key, expires_at),
      UPDATE (expires_at),
      DELETE
  ON TABLE http_idempotency_records TO agendoxa_maintenance;

-- Operator console (operator-console-runbook): onboarding, memberships,
-- credential reset, session revocation and global deactivation. Column-scoped
-- UPDATE privileges also allow the row locks the console takes.
REVOKE ALL ON TABLE users, tenants, roles, permissions, role_permissions,
  tenant_memberships, user_sessions, audit_events, instance_audit_events,
  availability_calendars
  FROM agendoxa_console;
GRANT SELECT, INSERT ON TABLE users TO agendoxa_console;
GRANT UPDATE (credential_ref, status, updated_at) ON TABLE users TO agendoxa_console;
GRANT SELECT, INSERT ON TABLE tenants TO agendoxa_console;
GRANT UPDATE (updated_at) ON TABLE tenants TO agendoxa_console;
-- With resource_id omitted, the scope constraint permits only tenant calendars.
GRANT INSERT (tenant_id, scope) ON TABLE availability_calendars TO agendoxa_console;
GRANT SELECT, INSERT ON TABLE roles TO agendoxa_console;
GRANT SELECT ON TABLE permissions TO agendoxa_console;
GRANT SELECT, INSERT ON TABLE role_permissions TO agendoxa_console;
GRANT SELECT, INSERT ON TABLE tenant_memberships TO agendoxa_console;
GRANT UPDATE (status, deactivated_at, updated_at) ON TABLE tenant_memberships TO agendoxa_console;
GRANT SELECT (user_id, issued_at, expires_at, revoked_at) ON TABLE user_sessions TO agendoxa_console;
GRANT UPDATE (revoked_at) ON TABLE user_sessions TO agendoxa_console;
GRANT INSERT ON TABLE audit_events, instance_audit_events TO agendoxa_console;
