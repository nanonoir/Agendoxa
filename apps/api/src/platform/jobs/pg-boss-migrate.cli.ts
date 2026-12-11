// Standalone CLI entrypoint for migrating the dedicated pg-boss schema
// outside Drizzle and outside NestJS runtime privileges (ADR-0005, D4).
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { migrateJobsSchema } from './pg-boss-bootstrap.js';
import { readPgBossMigrationConfig } from './pg-boss-config.js';

const rootEnv = fileURLToPath(new URL('../../../../../.env', import.meta.url));
try {
  // Classify the environment from the caller or the repository's explicit
  // local/test NODE_ENV, never from a permissive default.
  try {
    if (existsSync(rootEnv)) process.loadEnvFile(rootEnv);
  } catch {
    throw new Error('Could not load the jobs migration environment');
  }
  const { connectionString, schema } = readPgBossMigrationConfig();
  try {
    const result = await migrateJobsSchema(connectionString, schema);
    console.log(
      `pg-boss schema "${result.schema}" ready (version ${String(result.schemaVersion)}).`,
    );
  } catch {
    // Driver errors can include connection details; never print them here.
    throw new Error(
      'Could not migrate the pg-boss schema; check credentials, connectivity and migration privileges',
    );
  }
} catch (error) {
  console.error(
    error instanceof Error ? error.message : 'Jobs migration failed',
  );
  process.exitCode = 1;
}
