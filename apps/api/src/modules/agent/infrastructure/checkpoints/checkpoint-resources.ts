import { PostgresSaver } from '@langchain/langgraph-checkpoint-postgres';
import type { BaseCheckpointSaver } from '@langchain/langgraph';
import pg from 'pg';
import { CHECKPOINT_SCHEMA } from './provision-agent-checkpoints.js';

export interface CheckpointResources {
  saver: BaseCheckpointSaver;
  /** Idempotent. Called only after in-flight checkpoint writes have settled. */
  close: () => Promise<void>;
}

/** Runtime pool. Provisioning stays on the explicit setup path. */
export function openCheckpointResources(
  connectionString: string,
  maxConnections = 2,
): CheckpointResources {
  if (
    !connectionString.startsWith('postgres://') &&
    !connectionString.startsWith('postgresql://')
  ) {
    throw new Error('Invalid checkpoint connection');
  }
  if (
    !Number.isInteger(maxConnections) ||
    maxConnections < 1 ||
    maxConnections > 4
  ) {
    throw new Error('Checkpoint pool size must be between 1 and 4');
  }
  const pool = new pg.Pool({
    connectionString,
    max: maxConnections,
    connectionTimeoutMillis: 5_000,
    idleTimeoutMillis: 10_000,
    statement_timeout: 15_000,
    application_name: 'agendoxa-agent-checkpoints',
  });
  pool.on('error', () => undefined);
  let ended = false;
  return {
    saver: new PostgresSaver(pool, undefined, { schema: CHECKPOINT_SCHEMA }),
    close: async () => {
      if (ended) return;
      ended = true;
      await pool.end();
    },
  };
}
