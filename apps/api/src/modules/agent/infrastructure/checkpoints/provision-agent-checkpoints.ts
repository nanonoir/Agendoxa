import { PostgresSaver } from '@langchain/langgraph-checkpoint-postgres';
import pg from 'pg';

export const CHECKPOINT_SCHEMA = 'agent_checkpoints';
const DML_TABLES = [
  'agent_checkpoints.checkpoints',
  'agent_checkpoints.checkpoint_blobs',
  'agent_checkpoints.checkpoint_writes',
].join(', ');

/** Explicit provisioning only. Every new session must own the schema lock. */
export async function provisionAgentCheckpoints(
  connectionString: string,
  runtimeRole: string,
): Promise<void> {
  if (!connectionString || !/^[a-z_][a-z0-9_]{0,62}$/.test(runtimeRole)) {
    throw new Error('Invalid checkpoint provisioning configuration');
  }
  const role = pg.escapeIdentifier(runtimeRole);
  const pool = new pg.Pool({
    connectionString,
    max: 1,
    idleTimeoutMillis: 0,
    connectionTimeoutMillis: 5_000,
    statement_timeout: 15_000,
    onConnect: async (client) => {
      const { rows } = await client.query<{ locked: boolean }>(
        "SELECT pg_try_advisory_lock(hashtext('agendoxa'), hashtext($1)) AS locked",
        [CHECKPOINT_SCHEMA],
      );
      if (!rows[0]?.locked) throw new Error('Checkpoint provisioning is busy');
    },
  });
  pool.on('error', () => undefined);
  try {
    const { rows } = await pool.query<{ allowed: boolean }>(
      `SELECT rolcanlogin AND rolname <> current_user
        AND NOT (rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls)
        AND NOT EXISTS (SELECT 1 FROM pg_auth_members WHERE member = pg_roles.oid)
        AND NOT EXISTS (
          SELECT 1 FROM pg_auth_members WHERE roleid = pg_roles.oid
            AND (inherit_option OR set_option)
        )
        AND NOT EXISTS (
          SELECT 1 FROM pg_namespace WHERE nspname = $2 AND nspowner = pg_roles.oid
        ) AS allowed
      FROM pg_roles WHERE rolname = $1`,
      [runtimeRole, CHECKPOINT_SCHEMA],
    );
    if (!rows[0]?.allowed) throw new Error('Unsafe checkpoint runtime role');
    await new PostgresSaver(pool, undefined, {
      schema: CHECKPOINT_SCHEMA,
    }).setup();
    // Do not replace another grantee implicitly. Check effective permissions,
    // including inherited and column-level grants, before changing any ACL.
    const { rows: existing } = await pool.query(
      `SELECT 1
       FROM pg_namespace AS ns CROSS JOIN pg_roles AS r
       WHERE ns.nspname = $2 AND r.rolname NOT IN ($1, current_user)
         AND r.oid <> ns.nspowner AND NOT r.rolsuper AND left(r.rolname, 3) <> 'pg_'
         AND (
           has_schema_privilege(r.oid, ns.oid, 'USAGE, CREATE')
           OR EXISTS (
             SELECT 1 FROM pg_class AS c
             WHERE c.relnamespace = ns.oid AND c.relkind IN ('r', 'p')
               AND (
                 has_table_privilege(r.oid, c.oid, 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER, MAINTAIN')
                 OR has_any_column_privilege(r.oid, c.oid, 'SELECT, INSERT, UPDATE, REFERENCES')
               )
           )
         )
       LIMIT 1`,
      [runtimeRole, CHECKPOINT_SCHEMA],
    );
    if (existing.length) {
      throw new Error('Another role still has checkpoint permissions');
    }
    await pool.query(`
      REVOKE ALL ON SCHEMA ${CHECKPOINT_SCHEMA} FROM PUBLIC, ${role};
      GRANT USAGE ON SCHEMA ${CHECKPOINT_SCHEMA} TO ${role};
      REVOKE ALL ON ALL TABLES IN SCHEMA ${CHECKPOINT_SCHEMA} FROM PUBLIC, ${role};
      GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE ${DML_TABLES} TO ${role};
    `);
  } finally {
    await pool.end();
  }
}
