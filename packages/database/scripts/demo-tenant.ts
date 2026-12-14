import { createDatabase } from '../src/client.js';
import { databaseUrl } from './environment.js';
import { DemoTenantError, provisionDemoTenant } from '../src/demo-tenant.js';
import {
  formatDemoTenantSummary,
  parseDemoTenantCommand,
} from '../src/demo-tenant-command.js';

// Fills an existing demo tenant with synthetic data (docs/references/demo-tenant.md).
// Production runs the same code from the API image: ops/demo-tenant.mjs.
const command = parseDemoTenantCommand(process.env);
if ('error' in command) {
  console.error(command.error);
  process.exit(1);
}
const { slug, edition, ...options } = command;

const connection = createDatabase(databaseUrl());
try {
  const result = await provisionDemoTenant(connection.pool, {
    slug,
    edition,
    ...options,
  });
  console.log(formatDemoTenantSummary(slug, edition, result));
} catch (error) {
  if (!(error instanceof DemoTenantError)) throw error;
  console.error(error.message);
  process.exitCode = 1;
} finally {
  await connection.close();
}
