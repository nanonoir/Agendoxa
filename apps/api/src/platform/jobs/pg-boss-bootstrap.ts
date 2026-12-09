// Standalone pg-boss schema bootstrap and migration helper (ADR-0005, D4).
// Keeps DDL privileges strictly separated from normal NestJS runtime execution
// (`migrate: false`, `createSchema: false`) and outside Drizzle migrations.
import { PgBoss } from 'pg-boss';
import {
  DEFAULT_PGBOSS_SCHEMA,
  validatePgBossSchemaName,
} from './pg-boss-config.js';

export interface MigrateJobsSchemaResult {
  readonly schema: string;
  readonly schemaVersion: number | null;
}

/**
 * Creates or migrates the dedicated `pg-boss` schema using migration-privileged
 * credentials and closes its pool immediately afterwards.
 */
export async function migrateJobsSchema(
  connectionString: string,
  schema: string = DEFAULT_PGBOSS_SCHEMA,
): Promise<MigrateJobsSchemaResult> {
  if (!connectionString.trim()) {
    throw new Error(
      'PGBOSS_DATABASE_URL or DATABASE_URL is required for jobs schema migration',
    );
  }
  const validatedSchema = validatePgBossSchemaName(schema);
  const boss = new PgBoss({
    connectionString,
    schema: validatedSchema,
    max: 2,
    migrate: true,
    createSchema: true,
    supervise: false,
    schedule: false,
  });

  boss.on('error', (error) => {
    process.emitWarning(`pg-boss migration warning: ${error.name}`, {
      code: 'PGBOSS_MIGRATION_ERROR',
    });
  });

  try {
    await boss.start();
    const schemaVersion = await boss.schemaVersion();
    return { schema: validatedSchema, schemaVersion };
  } finally {
    await boss.stop({ graceful: true, timeout: 5_000 });
  }
}
