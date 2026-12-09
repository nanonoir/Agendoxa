import { randomUUID } from 'node:crypto';
import pg from 'pg';

/** Dedicated PostgreSQL fixture; never provisions the configured parent DB. */
export async function createAgentCheckpointDatabase() {
  const testUrl = new URL(
    process.env.DATABASE_URL_TEST ?? 'postgres://localhost',
  );
  if (!testUrl.pathname.endsWith('_test')) {
    throw new Error(
      'DATABASE_URL_TEST must point to a database ending in _test',
    );
  }
  const suffix = randomUUID().replaceAll('-', '');
  const database = `agendoxa_agent_${suffix}`;
  const role = `agent_${suffix}`;
  const password = randomUUID();
  const admin = new pg.Pool({ connectionString: testUrl.toString(), max: 1 });
  const provision = new URL(testUrl);
  provision.pathname = `/${database}`;
  const runtime = new URL(provision);
  runtime.username = role;
  runtime.password = password;
  let databaseCreated = false;
  let roleCreated = false;
  const close = async () => {
    try {
      if (databaseCreated)
        await admin.query(`DROP DATABASE "${database}" WITH (FORCE)`);
      if (roleCreated) await admin.query(`DROP ROLE "${role}"`);
    } finally {
      await admin.end();
    }
  };
  try {
    await admin.query(`CREATE DATABASE "${database}"`);
    databaseCreated = true;
    await admin.query(
      `CREATE ROLE "${role}" LOGIN NOINHERIT PASSWORD ${pg.escapeLiteral(password)}`,
    );
    roleCreated = true;
    return {
      provision: provision.toString(),
      runtime: runtime.toString(),
      role,
      close,
    };
  } catch (error) {
    await close();
    throw error;
  }
}
