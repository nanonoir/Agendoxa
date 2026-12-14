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
      adoptConfig: boolean;
      dryRun: boolean;
    }
  | { error: string };

/**
 * Reads DEMO_TENANT_SLUG, DEMO_SEED_CONFIRM and DEMO_SEED_EDITION. Refuses
 * without the slug and a confirmation that repeats it, so a copied command
 * never writes into another business by accident. DEMO_STAFF_PASSWORD and
 * DEMO_EVALUATOR_PASSWORD are optional account credentials, passed on as is.
 * DEMO_ADOPT_CONFIG and DEMO_SEED_DRY_RUN accept only true or false, so a
 * misspelled dry run never writes.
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
  for (const name of ['DEMO_ADOPT_CONFIG', 'DEMO_SEED_DRY_RUN']) {
    if (!['', 'true', 'false'].includes(env[name] ?? ''))
      return { error: `Set ${name} to true or false, or leave it unset.` };
  }
  return {
    slug,
    edition,
    adoptConfig: env.DEMO_ADOPT_CONFIG === 'true',
    dryRun: env.DEMO_SEED_DRY_RUN === 'true',
    passwords: {
      staff: env.DEMO_STAFF_PASSWORD || undefined,
      evaluador: env.DEMO_EVALUATOR_PASSWORD || undefined,
    },
  };
}

const describe = (outcome: CredentialOutcome) =>
  ({
    SET: 'set',
    EXISTING: 'kept (already had one)',
    ALIGNED: 'aligned',
    UNCHANGED: 'unchanged',
    NONE: 'not set',
  })[outcome];

const list = (emails: string[]) => emails.join(', ') || 'none';

/** One line with counts and account states only: no ids, URLs or passwords. */
export function formatDemoTenantSummary(
  slug: string,
  edition: string,
  result: DemoTenantResult,
): string {
  const { config, legacyEvaluators } = result;
  return (
    (result.dryRun ? '[dry run: nothing was written] ' : '') +
    `Demo data for "${slug}" (edition ${edition}, today ${result.anchorDate} in the business timezone): ` +
    `${result.created.bookings} new bookings, ` +
    `${result.created.skippedOccupied} skipped on occupied slots, ` +
    `${result.created.skippedBlocked} inside active blocks, ` +
    `${result.created.skippedInactive} on deactivated services or resources; ` +
    `training block ${result.trainingBlock === 'ACTIVE' ? 'in effect' : 'withdrawn (it would cover current bookings)'}. ` +
    `Base hours ${config.hours.toLowerCase()}; deposit policy ${config.deposit.toLowerCase()}. ` +
    `Legacy evaluator memberships deactivated: ${list(legacyEvaluators.retired)}; left as Admin or protected: ${list(legacyEvaluators.protected)}. ` +
    `Permissions added to the existing Evaluador role: ${list(result.evaluatorPermissionsAdded)}. ` +
    `Accounts: staff credential ${describe(result.credentials.staff)}, evaluador credential ${describe(result.credentials.evaluador)}. ` +
    'No holds, messages or jobs were created.'
  );
}
