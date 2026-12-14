import type {
  CredentialOutcome,
  DemoTenantOptions,
  DemoTenantResult,
} from './demo-tenant.js';

// Guards and output shared by `pnpm db:demo-tenant` (scripts/demo-tenant.ts)
// and the production executor `ops/demo-tenant.mjs` in the API image, so both
// refuse and report the same way (docs/references/demo-tenant.md).

const SLUG = /^[a-z0-9]+(-[a-z0-9]+)*$/;

export type DemoTenantCommand =
  | {
      slug: string;
      edition: string;
      passwords: NonNullable<DemoTenantOptions['passwords']>;
    }
  | { error: string };

/**
 * Reads DEMO_TENANT_SLUG, DEMO_SEED_CONFIRM and DEMO_SEED_EDITION. Refuses
 * without the slug and a confirmation that repeats it, so a copied command
 * never writes into another business by accident. DEMO_STAFF_PASSWORD and
 * DEMO_EVALUATOR_PASSWORD are optional account credentials, passed on as is.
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
  return {
    slug,
    edition,
    passwords: {
      staff: env.DEMO_STAFF_PASSWORD || undefined,
      evaluador: env.DEMO_EVALUATOR_PASSWORD || undefined,
    },
  };
}

const describe = (outcome: CredentialOutcome) =>
  ({ SET: 'set', EXISTING: 'kept (already had one)', NONE: 'not set' })[
    outcome
  ];

/** One line with counts and account states only: no ids, URLs or passwords. */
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
    `Accounts: staff credential ${describe(result.credentials.staff)}, evaluador credential ${describe(result.credentials.evaluador)}. ` +
    'No holds, messages or jobs were created.'
  );
}
