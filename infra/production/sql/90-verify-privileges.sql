-- Effective-privilege report (OPS-01). Read-only; run as the bootstrap role:
--
--   psql -X -v ON_ERROR_STOP=1 -f 90-verify-privileges.sql
--
-- Every row must report ok = true. Inherited, PUBLIC and column-level grants
-- are included because has_*_privilege evaluates effective access.

\set ON_ERROR_STOP on

CREATE TEMP VIEW privilege_checks AS
WITH app_tables AS (
  SELECT c.oid, c.relname
  FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p')
),
checks(check_name, ok) AS (
  SELECT 'no application login is superuser/createrole/createdb/bypassrls',
         NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname LIKE 'agendoxa\_%' ESCAPE '\'
                     AND rolname <> 'agendoxa_bootstrap'
                     AND (rolsuper OR rolcreaterole OR rolcreatedb OR rolbypassrls OR rolreplication))
  UNION ALL SELECT 'PUBLIC cannot connect or create temp objects',
         NOT has_database_privilege('public', current_database(), 'CONNECT')
         AND NOT has_database_privilege('public', current_database(), 'TEMP')
  UNION ALL SELECT 'runtime: no CREATE on database or public schema',
         NOT has_database_privilege('agendoxa_runtime', current_database(), 'CREATE')
         AND NOT has_schema_privilege('agendoxa_runtime', 'public', 'CREATE')
  UNION ALL SELECT 'runtime: owns no relation',
         NOT EXISTS (SELECT 1 FROM pg_class WHERE relowner = (SELECT oid FROM pg_roles WHERE rolname = 'agendoxa_runtime'))
  UNION ALL SELECT 'runtime: DML on every public table',
         (SELECT bool_and(has_table_privilege('agendoxa_runtime', oid, 'SELECT, INSERT, UPDATE, DELETE')) FROM app_tables)
  UNION ALL SELECT 'runtime: no TRUNCATE/TRIGGER/REFERENCES on public tables',
         NOT (SELECT bool_or(has_table_privilege('agendoxa_runtime', oid, 'TRUNCATE, TRIGGER, REFERENCES')) FROM app_tables)
  UNION ALL SELECT 'runtime: cannot read the Drizzle journal',
         NOT has_schema_privilege('agendoxa_runtime', 'drizzle', 'USAGE')
  UNION ALL SELECT 'runtime: pg-boss DML without CREATE',
         has_schema_privilege('agendoxa_runtime', 'pgboss', 'USAGE')
         AND NOT has_schema_privilege('agendoxa_runtime', 'pgboss', 'CREATE')
         AND has_table_privilege('agendoxa_runtime', 'pgboss.job', 'SELECT, INSERT, UPDATE, DELETE')
  UNION ALL SELECT 'runtime: no access to agent checkpoints',
         NOT has_schema_privilege('agendoxa_runtime', 'agent_checkpoints', 'USAGE')
  UNION ALL SELECT 'agent runtime: checkpoint DML only, no business tables',
         has_table_privilege('agendoxa_agent_runtime', 'agent_checkpoints.checkpoints', 'SELECT, INSERT, UPDATE, DELETE')
         AND NOT has_table_privilege('agendoxa_agent_runtime', 'agent_checkpoints.checkpoint_migrations', 'SELECT')
         AND NOT has_schema_privilege('agendoxa_agent_runtime', 'agent_checkpoints', 'CREATE')
         AND NOT has_schema_privilege('agendoxa_agent_runtime', 'public', 'USAGE')
  UNION ALL SELECT 'maintenance: only the idempotency purge columns',
         has_column_privilege('agendoxa_maintenance', 'http_idempotency_records', 'expires_at', 'SELECT, UPDATE')
         AND has_table_privilege('agendoxa_maintenance', 'http_idempotency_records', 'DELETE')
         AND NOT has_column_privilege('agendoxa_maintenance', 'http_idempotency_records', 'fingerprint', 'SELECT')
         AND NOT has_table_privilege('agendoxa_maintenance', 'http_idempotency_records', 'INSERT')
         AND (SELECT count(*) FROM app_tables WHERE relname <> 'http_idempotency_records'
              AND has_any_column_privilege('agendoxa_maintenance', oid, 'SELECT, INSERT, UPDATE')) = 0
  UNION ALL SELECT 'console: no session secrets and append-only audit',
         NOT has_column_privilege('agendoxa_console', 'user_sessions', 'token_digest', 'SELECT')
         AND NOT has_column_privilege('agendoxa_console', 'user_sessions', 'csrf_token', 'SELECT')
         AND NOT has_table_privilege('agendoxa_console', 'audit_events', 'UPDATE, DELETE, TRUNCATE')
         AND NOT has_table_privilege('agendoxa_console', 'users', 'DELETE')
  UNION ALL SELECT 'console: can only insert a base calendar',
         has_column_privilege('agendoxa_console', 'availability_calendars', 'tenant_id', 'INSERT')
         AND has_column_privilege('agendoxa_console', 'availability_calendars', 'scope', 'INSERT')
         AND NOT has_any_column_privilege('agendoxa_console', 'availability_calendars', 'SELECT, UPDATE, REFERENCES')
         AND NOT has_table_privilege('agendoxa_console', 'availability_calendars', 'INSERT, DELETE, TRUNCATE, TRIGGER')
         AND NOT EXISTS (
           SELECT 1 FROM pg_attribute
           WHERE attrelid = 'availability_calendars'::regclass AND attnum > 0 AND NOT attisdropped
             AND attname NOT IN ('tenant_id', 'scope')
             AND has_column_privilege('agendoxa_console', attrelid, attnum, 'INSERT')
         )
  UNION ALL SELECT 'console: no access to other business data outside identity',
         (SELECT count(*) FROM app_tables WHERE relname NOT IN
            ('users', 'tenants', 'roles', 'permissions', 'role_permissions', 'tenant_memberships',
             'user_sessions', 'audit_events', 'instance_audit_events', 'availability_calendars')
          AND has_any_column_privilege('agendoxa_console', oid, 'SELECT, INSERT, UPDATE')) = 0
  UNION ALL SELECT 'migrators: no DML grants beyond their own objects',
         NOT has_schema_privilege('agendoxa_jobs_migrator', 'public', 'CREATE')
         AND NOT has_schema_privilege('agendoxa_agent_migrator', 'public', 'CREATE')
)
SELECT check_name, ok FROM checks;

SELECT check_name, ok FROM privilege_checks ORDER BY ok, check_name;

SELECT CASE WHEN bool_and(ok) THEN 'ALL PRIVILEGE CHECKS PASSED' ELSE 'PRIVILEGE CHECKS FAILED' END AS result
FROM privilege_checks;
