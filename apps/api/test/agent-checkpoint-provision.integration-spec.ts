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
  } finally {
    await Promise.allSettled([owner.end(), runtime.end()]);
    await fixture.close();
  }
}, 15_000);
