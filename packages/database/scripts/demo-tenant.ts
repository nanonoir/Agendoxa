import { createDatabase } from '../src/client.js';
import { databaseUrl } from './environment.js';
import {
  DemoTenantError,
  provisionDemoTenant,
} from './demo-tenant-provision.js';

// Fills an existing demo tenant with synthetic data (docs/references/demo-tenant.md).
// Refuses without the slug and a confirmation that repeats it, so a copied
// command never writes into another business by accident.
const slug = process.env.DEMO_TENANT_SLUG?.trim() ?? '';
const edition = process.env.DEMO_SEED_EDITION?.trim() || '1';
if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(slug)) {
  console.error('Set DEMO_TENANT_SLUG to the slug of the demo tenant.');
  process.exit(1);
}
if (process.env.DEMO_SEED_CONFIRM !== slug) {
  console.error('Set DEMO_SEED_CONFIRM to the same slug to confirm.');
  process.exit(1);
}

const connection = createDatabase(databaseUrl());
try {
  const result = await provisionDemoTenant(connection.pool, { slug, edition });
  console.log(
    `Demo data for "${slug}" (edition ${edition}, today ${result.anchorDate} in the business timezone): ` +
      `${result.created.bookings} new bookings, ` +
      `${result.created.skippedOccupied} skipped on occupied slots, ` +
      `${result.created.skippedBlocked} inside active blocks, ` +
      `${result.created.skippedInactive} on deactivated services or resources; ` +
      `training block ${result.trainingBlock === 'ACTIVE' ? 'in effect' : 'withdrawn (it would cover current bookings)'}. ` +
      'No credentials, holds, messages or jobs were created.',
  );
} catch (error) {
  if (!(error instanceof DemoTenantError)) throw error;
  console.error(error.message);
  process.exitCode = 1;
} finally {
  await connection.close();
}
