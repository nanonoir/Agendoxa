import pg from 'pg';
import { expect, it } from 'vitest';
import {
  CHECKPOINT_SCHEMA,
  provisionAgentCheckpoints,
} from '../src/modules/agent/infrastructure/checkpoints/provision-agent-checkpoints.js';
import { createAgentCheckpointDatabase } from './fixtures/agent-checkpoint-database.js';

it('serializes explicit provisioning and restricts the runtime role', async () => {
  const fixture = await createAgentCheckpointDatabase();
  const owner = new pg.Pool({ connectionString: fixture.provision });
  const runtime = new pg.Pool({ connectionString: fixture.runtime });
  // DROP DATABASE ... WITH (FORCE) in teardown may terminate idle clients
  // (57P01) while the pools are still ending; that is expected cleanup.
  owner.on('error', () => undefined);
  runtime.on('error', () => undefined);
  try {
    const lock = await owner.connect();
    try {
      await lock.query(
        "SELECT pg_advisory_lock(hashtext('agendoxa'), hashtext($1))",
        [CHECKPOINT_SCHEMA],
      );
      await expect(
        provisionAgentCheckpoints(fixture.provision, fixture.role),
      ).rejects.toThrow('Checkpoint provisioning is busy');
    } finally {
      try {
        await lock.query(
          "SELECT pg_advisory_unlock(hashtext('agendoxa'), hashtext($1))",
          [CHECKPOINT_SCHEMA],
        );
      } finally {
        lock.release(true);
      }
    }
    await expect(
      provisionAgentCheckpoints(fixture.provision, fixture.role),
    ).resolves.toBeUndefined();
    await expect(
      provisionAgentCheckpoints(fixture.provision, fixture.role),
    ).resolves.toBeUndefined();
    await owner.query('CREATE TABLE public.business_probe (id integer)');
    await expect(
      runtime.query('SELECT * FROM agent_checkpoints.checkpoints'),
    ).resolves.toMatchObject({ rowCount: 0 });
    for (const query of [
      'SELECT * FROM agent_checkpoints.checkpoint_migrations',
      'SELECT * FROM public.business_probe',
      'CREATE TABLE agent_checkpoints.forbidden (id integer)',
    ]) {
      await expect(runtime.query(query)).rejects.toMatchObject({
        code: '42501',
      });
    }
    const replacement = `${fixture.role}_next`;
    const replacementSql = pg.escapeIdentifier(replacement);
    await owner.query(`CREATE ROLE ${replacementSql} LOGIN`);
    try {
      const privileges = async (role: string) =>
        (
          await owner.query(
            `SELECT has_schema_privilege($1, 'agent_checkpoints', 'USAGE') AS usage,
                  has_table_privilege($1, 'agent_checkpoints.checkpoints', 'SELECT') AS reads,
                  has_table_privilege($1, 'agent_checkpoints.checkpoints', 'INSERT') AS writes`,
            [role],
          )
        ).rows[0];
      const granted = { usage: true, reads: true, writes: true };
      const denied = { usage: false, reads: false, writes: false };
      await expect(
        provisionAgentCheckpoints(fixture.provision, replacement),
      ).rejects.toThrow('Another role still has checkpoint permissions');
      await expect(privileges(fixture.role)).resolves.toEqual(granted);
      await expect(privileges(replacement)).resolves.toEqual(denied);

      const old = pg.escapeIdentifier(fixture.role);
      await owner.query(`
        REVOKE ALL ON ALL TABLES IN SCHEMA agent_checkpoints FROM ${old};
        REVOKE ALL ON SCHEMA agent_checkpoints FROM ${old};
      `);
      for (const inherit of [true, false]) {
        await owner.query(`
          GRANT ${replacementSql} TO ${old} WITH INHERIT ${inherit};
          GRANT ${replacementSql} TO ${old} WITH SET ${!inherit};
        `);
        const { rows } = await owner.query(
          `SELECT pg_has_role($1, $2, 'USAGE') AS inherits,
                  pg_has_role($1, $2, 'SET') AS can_set`,
          [fixture.role, replacement],
        );
        expect(rows[0]).toEqual({ inherits: inherit, can_set: !inherit });
        await expect(
          provisionAgentCheckpoints(fixture.provision, replacement),
        ).rejects.toThrow('Unsafe checkpoint runtime role');
        await expect(privileges(fixture.role)).resolves.toEqual(denied);
        await expect(privileges(replacement)).resolves.toEqual(denied);
        await owner.query(`REVOKE ${replacementSql} FROM ${old}`);
      }
      await expect(
        provisionAgentCheckpoints(fixture.provision, replacement),
      ).resolves.toBeUndefined();
      await expect(privileges(fixture.role)).resolves.toEqual(denied);
      await expect(privileges(replacement)).resolves.toEqual(granted);
    } finally {
      await owner.query(`
        REVOKE ALL ON ALL TABLES IN SCHEMA agent_checkpoints FROM ${replacementSql};
        REVOKE ALL ON SCHEMA agent_checkpoints FROM ${replacementSql};
        DROP ROLE ${replacementSql};
      `);
    }
  } finally {
    await Promise.allSettled([owner.end(), runtime.end()]);
    await fixture.close();
  }
}, 15_000);
