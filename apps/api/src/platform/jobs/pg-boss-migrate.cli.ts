// Standalone CLI entrypoint for migrating the dedicated pg-boss schema
// outside Drizzle and outside NestJS runtime privileges (ADR-0005, D4).
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { migrateJobsSchema } from './pg-boss-bootstrap.js';
import { DEFAULT_PGBOSS_SCHEMA } from './pg-boss-config.js';

const rootEnv = fileURLToPath(new URL('../../../../../.env', import.meta.url));
if (existsSync(rootEnv)) {
  process.loadEnvFile(rootEnv);
}

const connectionString =
  process.env.PGBOSS_DATABASE_URL ?? process.env.DATABASE_URL ?? '';
const schema = process.env.PGBOSS_SCHEMA ?? DEFAULT_PGBOSS_SCHEMA;

const result = await migrateJobsSchema(connectionString, schema);
console.log(
  `pg-boss schema "${result.schema}" ready (version ${String(result.schemaVersion)}).`,
);
