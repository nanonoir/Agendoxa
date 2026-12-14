import { and, asc, eq, inArray } from 'drizzle-orm';
import type pg from 'pg';
import { runTransaction } from './client.js';
import {
  CUSTOMERS,
  demoId,
  insertBooking,
  occupied,
  zonedInstant,
  type BookingToInsert,
  type PlannedStatus,
} from './demo-tenant.js';
import {
  bookingPolicies,
  bookings,
  customers,
  resources,
  roles,
  serviceResources,
  services,
  tenantMemberships,
  tenants,
} from './schema/index.js';

// Evaluation profile for an operating business (functional pilot SPEC-01,
// RF-04). Unlike the demo seed it never writes commercial configuration
// (branding, catalog, calendars, blocks, policies, staff or roles) and never
// creates current or future occupancy: only fictitious customers and terminal
// bookings that ended at least a day ago, written the way the CRM commands
// would (one closed BOOKING claim and the events of each status change). No
// HOLDs, conversations, notices, jobs, payments or credentials. Every id is
// derived from the tenant and an `eval:` key, so the profile is identifiable
// and a second run of the same edition writes nothing.

const DAY_MS = 86_400_000;
const MINUTE_MS = 60_000;
const DAYS_BACK = 21;
const PER_DAY = 2;
const CUSTOMER_COUNT = 12;
const TIMES = ['10:00', '11:30', '15:00', '17:30'] as const;

/** Fictitious people; phones in the reserved +1 202 555 01xx range. */
export const EVALUATION_CUSTOMERS = CUSTOMERS.slice(0, CUSTOMER_COUNT).map(
  ({ fullName }, index) => ({
    key: `eval:customer:${index}`,
    fullName,
    phone: `+12025550${150 + index}`,
  }),
);

export class EvaluationProfileError extends Error {
  override name = 'EvaluationProfileError';
}

export interface EvaluationProfileOptions {
  slug: string;
  edition?: string;
  now?: Date;
}

export interface EvaluationProfileResult {
  tenantId: string;
  created: { customers: number; bookings: number };
  skipped: { existing: number; occupied: number };
}

interface CompatiblePair {
  serviceId: string;
  resourceId: string;
  duration: number;
  price: string;
}

const statusFor = (n: number): PlannedStatus =>
  n % 7 === 3 ? 'NO_SHOW' : n % 5 === 2 ? 'CANCELLED' : 'COMPLETED';

const localDate = (instant: number, timeZone: string) =>
  new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(instant);

export async function provisionEvaluationProfile(
  pool: pg.Pool,
  { slug, edition = '1', now = new Date() }: EvaluationProfileOptions,
): Promise<EvaluationProfileResult> {
  if (!/^[a-z0-9-]{1,32}$/.test(edition))
    throw new EvaluationProfileError('The edition must be 1-32 of [a-z0-9-].');
  return runTransaction(pool, async (tx) => {
    // Same tenant guard as the API: serializes with every writer of it.
    const [tenant] = await tx
      .select({
        id: tenants.id,
        timezone: tenants.timezone,
        collectionMode: tenants.collectionMode,
      })
      .from(tenants)
      .where(eq(tenants.slug, slug))
      .for('no key update');
    if (!tenant)
      throw new EvaluationProfileError(`No tenant has the slug "${slug}".`);
    const tenantId = tenant.id;
    const id = (key: string) => demoId(tenantId, key);

    // Preconditions, read only: the business's own Admin, policy and an
    // active service on an active compatible resource. Nothing is invented.
    const [admin] = await tx
      .select({ id: tenantMemberships.id })
      .from(tenantMemberships)
      .innerJoin(
        roles,
        and(
          eq(roles.tenantId, tenantMemberships.tenantId),
          eq(roles.id, tenantMemberships.roleId),
        ),
      )
      .where(
        and(
          eq(tenantMemberships.tenantId, tenantId),
          eq(tenantMemberships.status, 'ACTIVE'),
          eq(roles.systemKey, 'ADMIN'),
        ),
      )
      .orderBy(asc(tenantMemberships.createdAt))
      .limit(1);
    if (!admin)
      throw new EvaluationProfileError('The business has no active Admin.');
    const [tenantPolicy] = await tx
      .select({
        notice: bookingPolicies.notice,
        depositMode: bookingPolicies.depositMode,
      })
      .from(bookingPolicies)
      .where(
        and(
          eq(bookingPolicies.tenantId, tenantId),
          eq(bookingPolicies.scope, 'TENANT'),
        ),
      );
    // The pilot runs without deposits: CRM bookings carry no deposit here.
    if ((tenantPolicy?.depositMode ?? 'DISABLED') !== 'DISABLED')
      throw new EvaluationProfileError(
        'The evaluation bookings need a tenant policy without deposit.',
      );
    // 600 is the API's default notice when the policy leaves it unset.
    const policy = { notice: tenantPolicy?.notice ?? 600 };
    const pairs: CompatiblePair[] = await tx
      .select({
        serviceId: services.id,
        resourceId: resources.id,
        duration: services.duration,
        price: services.price,
      })
      .from(serviceResources)
      .innerJoin(
        services,
        and(
          eq(services.tenantId, serviceResources.tenantId),
          eq(services.id, serviceResources.serviceId),
        ),
      )
      .innerJoin(
        resources,
        and(
          eq(resources.tenantId, serviceResources.tenantId),
          eq(resources.id, serviceResources.resourceId),
        ),
      )
      .where(
        and(
          eq(serviceResources.tenantId, tenantId),
          eq(services.isActive, true),
          eq(resources.isActive, true),
        ),
      )
      .orderBy(asc(services.name), asc(resources.name));
    if (pairs.length === 0)
      throw new EvaluationProfileError(
        'The business has no active service on an active resource.',
      );

    // An edition keeps the day of its first run, recorded as its customers'
    // creation: a later run plans exactly the same bookings.
    const ANCHOR_OFFSET = (DAYS_BACK + 9) * DAY_MS;
    const [first] = await tx
      .select({ createdAt: customers.createdAt })
      .from(customers)
      .where(
        and(
          eq(customers.tenantId, tenantId),
          eq(customers.id, id(`e${edition}:${EVALUATION_CUSTOMERS[0]!.key}`)),
        ),
      );
    const anchor = first
      ? new Date(first.createdAt.getTime() + ANCHOR_OFFSET)
      : now;
    const since = new Date(anchor.getTime() - ANCHOR_OFFSET);
    const inserted = await tx
      .insert(customers)
      .values(
        EVALUATION_CUSTOMERS.map(({ key, fullName, phone }) => ({
          id: id(`e${edition}:${key}`),
          tenantId,
          fullName,
          phone,
          createdAt: since,
          updatedAt: since,
        })),
      )
      .onConflictDoNothing()
      .returning({ id: customers.id });
    const customerIds = EVALUATION_CUSTOMERS.map(({ key }) =>
      id(`e${edition}:${key}`),
    );
    const present = new Set(
      (
        await tx
          .select({ id: customers.id })
          .from(customers)
          .where(
            and(
              eq(customers.tenantId, tenantId),
              inArray(customers.id, customerIds),
            ),
          )
      ).map((row) => row.id),
    );

    let created = 0;
    let existing = 0;
    let skippedOccupied = 0;
    // Days strictly before yesterday in the business's time zone: every
    // booking ends at least a day before `now`.
    const today = localDate(anchor.getTime(), tenant.timezone);
    let n = 0;
    for (let day = DAYS_BACK; day >= 2; day--) {
      const date = localDate(
        Date.parse(`${today}T12:00:00Z`) - day * DAY_MS,
        tenant.timezone,
      );
      for (let slot = 0; slot < PER_DAY; slot++, n++) {
        const key = `eval:e${edition}:booking:${date}:${slot}`;
        const bookingId = id(key);
        const [already] = await tx
          .select({ id: bookings.id })
          .from(bookings)
          .where(eq(bookings.id, bookingId));
        if (already) {
          existing++;
          continue;
        }
        const pair = pairs[n % pairs.length]!;
        const customerId = customerIds[(n * 5) % customerIds.length]!;
        if (!present.has(customerId)) continue;
        const startAt = zonedInstant(
          date,
          TIMES[(n + slot) % TIMES.length]!,
          tenant.timezone,
        );
        const endAt = new Date(startAt.getTime() + pair.duration * MINUTE_MS);
        if (endAt.getTime() > anchor.getTime() - DAY_MS) continue;
        // Never overlap the business's own (real) occupancy of that time.
        if (await occupied(tx, tenantId, pair.resourceId, startAt, endAt)) {
          skippedOccupied++;
          continue;
        }
        const status = statusFor(n);
        const createdAt = new Date(startAt.getTime() - ((n % 3) + 1) * DAY_MS);
        const changedAt =
          status === 'CANCELLED'
            ? new Date(createdAt.getTime() + 2 * 3_600_000)
            : new Date(endAt.getTime() + 10 * MINUTE_MS);
        const booking: BookingToInsert = {
          startAt,
          endAt,
          status,
          createdAt,
          changedAt,
          service: { price: pair.price },
        };
        await insertBooking(tx, {
          tenantId,
          bookingId,
          customerId,
          serviceId: pair.serviceId,
          resourceId: pair.resourceId,
          actor: admin.id,
          booking,
          noticeSnapshot: policy.notice,
          collectionModeSnapshot: tenant.collectionMode,
          claimId: id(`${key}:claim`),
          eventId: (k: number) => id(`${key}:event:${k}`),
        });
        created++;
      }
    }
    return {
      tenantId,
      created: { customers: inserted.length, bookings: created },
      skipped: { existing, occupied: skippedOccupied },
    };
  });
}

export function formatEvaluationProfileSummary(
  slug: string,
  edition: string,
  result: EvaluationProfileResult,
): string {
  const { created, skipped } = result;
  return (
    `Evaluation profile for "${slug}" (edition ${edition}): ` +
    `${created.customers} new customers, ${created.bookings} new bookings; ` +
    `${skipped.existing} already present, ${skipped.occupied} skipped (occupied). ` +
    'No configuration, future occupancy, messages or jobs were written.'
  );
}
