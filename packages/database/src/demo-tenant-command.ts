import type { DemoTenantResult } from './demo-tenant.js';

// Guards and output shared by `pnpm db:demo-tenant` (scripts/demo-tenant.ts)
// and the production executor `ops/demo-tenant.mjs` in the API image, so both
// refuse and report the same way (docs/references/demo-tenant.md).

const SLUG = /^[a-z0-9]+(-[a-z0-9]+)*$/;

export type DemoTenantCommand =
  { slug: string; edition: string } | { error: string };

/**
 * Reads DEMO_TENANT_SLUG, DEMO_SEED_CONFIRM and DEMO_SEED_EDITION. Refuses
 * without the slug and a confirmation that repeats it, so a copied command
 * never writes into another business by accident.
 */
export function parseDemoTenantCommand(
  env: Readonly<Record<string, string | undefined>>,
): DemoTenantCommand {
  const slug = env.DEMO_TENANT_SLUG?.trim() ?? '';
  const edition = env.DEMO_SEED_EDITION?.trim() || '1';
  if (!SLUG.test(slug)) {
    return { error: 'Set DEMO_TENANT_SLUG to the slug of the demo tenant.' };
  }
  if (env.DEMO_SEED_CONFIRM !== slug) {
    return { error: 'Set DEMO_SEED_CONFIRM to the same slug to confirm.' };
  }
  return { slug, edition };
}

/** One line with counts only: no ids, connection details or credentials. */
export function formatDemoTenantSummary(
  slug: string,
  edition: string,
  result: DemoTenantResult,
): string {
  return (
    `Demo data for "${slug}" (edition ${edition}, today ${result.anchorDate} in the business timezone): ` +
    `${result.created.bookings} new bookings, ` +
    `${result.created.skippedOccupied} skipped on occupied slots, ` +
    `${result.created.skippedBlocked} inside active blocks, ` +
    `${result.created.skippedInactive} on deactivated services or resources; ` +
    `training block ${result.trainingBlock === 'ACTIVE' ? 'in effect' : 'withdrawn (it would cover current bookings)'}. ` +
    'No credentials, holds, messages or jobs were created.'
  );
}
