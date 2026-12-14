import { createHash } from 'node:crypto';
import { compare, hash } from 'bcrypt';
import {
  and,
  count,
  eq,
  gt,
  inArray,
  isNull,
  lt,
  notInArray,
  or,
  sql,
} from 'drizzle-orm';
import { runTransaction, type DatabaseTransaction } from './client.js';
import type pg from 'pg';
import {
  availabilityCalendars,
  availabilityExceptions,
  availabilityRules,
  bookingEvents,
  bookingPolicies,
  bookings,
  customers,
  permissions,
  resources,
  rolePermissions,
  roles,
  serviceResources,
  services,
  slotClaims,
  tenantMemberships,
  tenants,
  userSessions,
  users,
} from './schema/index.js';

// Synthetic demo dataset for one existing tenant (see
// docs/references/demo-tenant.md). It writes rows the way the API's CRM
// commands would: CRM bookings without deposit, one BOOKING claim each, and
// the events of every status change. It never writes HOLDs, conversations,
// notices, payments or jobs, so nothing it inserts can be picked
// up later by a job with an external effect.

const NAMESPACE = 'b9f2d0c4-5a7e-4c1b-9e8d-3f6a2c1d7e90';
const DAY_MS = 86_400_000;
const MINUTE_MS = 60_000;

/** UUID v5 of `tenantId:key`: stable across runs, distinct per tenant. */
export function demoId(tenantId: string, key: string): string {
  const namespace = Buffer.from(NAMESPACE.replaceAll('-', ''), 'hex');
  const hash = createHash('sha1')
    .update(namespace)
    .update(`${tenantId}:${key}`)
    .digest();
  hash[6] = (hash[6] & 0x0f) | 0x50;
  hash[8] = (hash[8] & 0x3f) | 0x80;
  const hex = hash.subarray(0, 16).toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

type Window = readonly [string, string];
type Hours = Readonly<Record<number, readonly Window[]>>;

// Weekday 0 is Sunday, as availability_rules stores it.
export const TENANT_HOURS: Hours = Object.fromEntries([
  ...[1, 2, 3, 4, 5].map((day) => [day, [['09:00', '18:00']]]),
  [6, [['09:00', '13:00']]],
]);
// Gonzalo works Tuesday to Thursday on his own calendar.
export const GONZALO_HOURS: Hours = Object.fromEntries(
  [2, 3, 4].map((day) => [day, [['09:00', '18:00']]]),
);

// Free commercial meetings: every price is zero.
export const SERVICES = [
  {
    key: 'diagnostico',
    name: 'Diagnóstico inicial',
    duration: 45,
    price: '0.00',
  },
  {
    key: 'asesoria',
    name: 'Asesoría de solución',
    duration: 30,
    price: '0.00',
  },
  {
    key: 'mejora',
    name: 'Reunión de mejora o nuevo alcance',
    duration: 45,
    price: '0.00',
  },
  {
    key: 'revision',
    name: 'Revisión de propuesta',
    duration: 30,
    price: '0.00',
  },
] as const;
type ServiceKey = (typeof SERVICES)[number]['key'];

export const RESOURCES = [
  {
    key: 'nahuel',
    name: 'Nahuel',
    services: ['diagnostico', 'asesoria', 'mejora', 'revision'],
  },
  {
    key: 'agustin',
    name: 'Agustín',
    services: ['diagnostico', 'asesoria', 'revision'],
  },
  {
    key: 'nuria',
    name: 'Nuria',
    services: ['diagnostico', 'asesoria', 'revision'],
  },
  {
    key: 'gonzalo',
    name: 'Gonzalo',
    services: ['asesoria', 'mejora', 'revision'],
  },
] as const;
type ResourceKey = (typeof RESOURCES)[number]['key'];

// Resources with their own calendar; the others follow the business hours.
const OWN_HOURS: Partial<Record<ResourceKey, Hours>> = {
  gonzalo: GONZALO_HOURS,
};

type Template = readonly [ResourceKey, string, ServiceKey];
// Weekday (Monday to Friday, 9-18). Gonzalo's templates only survive on the
// days he works; times are on the 15-minute grid and never overlap per resource.
const LONG_DAY: readonly Template[] = [
  ['nahuel', '09:00', 'diagnostico'],
  ['agustin', '09:30', 'asesoria'],
  ['gonzalo', '09:30', 'mejora'],
  ['nuria', '10:00', 'diagnostico'],
  ['nahuel', '10:00', 'asesoria'],
  ['gonzalo', '11:00', 'revision'],
  ['nahuel', '11:00', 'mejora'],
  ['agustin', '11:15', 'diagnostico'],
  ['nuria', '12:00', 'revision'],
  ['agustin', '14:00', 'revision'],
  ['nahuel', '14:30', 'revision'],
  ['nuria', '14:30', 'asesoria'],
  ['gonzalo', '15:00', 'mejora'],
  ['agustin', '15:30', 'diagnostico'],
  ['nahuel', '16:00', 'diagnostico'],
  ['nuria', '16:15', 'revision'],
  ['gonzalo', '16:30', 'asesoria'],
  ['agustin', '17:00', 'asesoria'],
  ['nuria', '17:15', 'diagnostico'],
];
// Saturday (9-13) and, unused because the business is closed, Sunday.
const SHORT_DAY: readonly Template[] = [
  ['nahuel', '09:00', 'diagnostico'],
  ['nuria', '09:15', 'diagnostico'],
  ['agustin', '09:30', 'asesoria'],
  ['nahuel', '10:00', 'asesoria'],
  ['agustin', '10:30', 'diagnostico'],
  ['nuria', '11:15', 'revision'],
  ['nahuel', '11:30', 'mejora'],
  ['agustin', '12:00', 'revision'],
  ['nuria', '12:15', 'diagnostico'],
];

// Fictitious owners of small businesses.
const FIRST_NAMES = [
  'Marcos',
  'Lucrecia',
  'Hernán',
  'Daniela',
  'Federico',
  'Mariana',
  'Esteban',
  'Gabriela',
  'Leandro',
  'Silvina',
  'Martín',
  'Verónica',
  'Pablo',
  'Natalia',
  'Sebastián',
  'Cecilia',
  'Diego',
  'Romina',
  'Andrés',
  'Luciana',
  'Emiliano',
  'Karina',
  'Matías',
  'Soledad',
];
const LAST_NAMES = [
  'Aguirre',
  'Barrios',
  'Coronel',
  'Duarte',
  'Echeverría',
  'Fernández',
  'Godoy',
  'Heredia',
  'Insaurralde',
  'Luna',
  'Medina',
  'Navarro',
];
// The reserved fictional range +1 202 555 0100-0199, never a real number.
export const CUSTOMERS = FIRST_NAMES.map((first, index) => ({
  key: `customer:${index}`,
  fullName: `${first} ${LAST_NAMES[index % LAST_NAMES.length]}`,
  phone: `+12025550${100 + index}`,
}));

/** Accounts of the dataset: the credential comes from the environment. */
export const ACCOUNTS = [
  {
    key: 'staff',
    email: 'staff@onflowlabs.com',
    fullName: 'Staff Onflowlabs',
    role: 'Staff',
    passwordVariable: 'DEMO_STAFF_PASSWORD',
    // An existing credential is never overwritten.
    alignCredential: false,
    // Like the former front desk: agenda, bookings and customers.
    permissions: [
      'schedule.view',
      'bookings.create',
      'bookings.cancel',
      'bookings.reschedule',
      'bookings.record_outcome',
      'customers.manage',
    ],
  },
  {
    key: 'evaluador',
    email: 'evaluador@devlights.com',
    fullName: 'Evaluador Devlights',
    role: 'Evaluador',
    passwordVariable: 'DEMO_EVALUATOR_PASSWORD',
    // Public during the MVP evaluation (D-B): kept equal to the variable (D-E).
    alignCredential: true,
    // Every delegable permission (functional pilot D15/D19), read from the catalog.
    permissions: 'DELEGABLE',
  },
] as const;
type AccountKey = (typeof ACCOUNTS)[number]['key'];

/**
 * Earlier evaluator accounts (D-E). Their membership in the provisioned tenant
 * is deactivated, never deleted; an Admin, system or protected one is left.
 */
export const LEGACY_EVALUATOR_EMAILS = ['evaluador@onflowlabs.com'] as const;

/** Same work factor as the API's runtime (`identity-runtime-config`). */
export const BCRYPT_COST = 12;
const PASSWORD_MAX_UTF8_BYTES = 72;

const BRANDING = 'Onflowlabs — Mantené tu negocio en corriente.';
const CANCEL_REASON = 'El cliente pidió cancelar.';

// ---------- Local time in the business timezone ----------

function localStamp(instant: number, timeZone: string): string {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-GB', {
      timeZone,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    })
      .formatToParts(instant)
      .map(({ type, value }) => [type, value]),
  );
  return `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}`;
}

/** The instant of a local date and time; a skipped time moves forward. */
export function zonedInstant(date: string, time: string, timeZone: string) {
  const target = Date.parse(`${date}T${time}:00Z`);
  const offset = (instant: number) =>
    Date.parse(`${localStamp(instant, timeZone)}:00Z`) -
    Math.floor(instant / MINUTE_MS) * MINUTE_MS;
  const candidates = [-DAY_MS, DAY_MS].map(
    (shift) => target - offset(target + shift),
  );
  const exact = candidates.filter(
    (candidate) => localStamp(candidate, timeZone) === `${date}T${time}`,
  );
  return new Date(Math.min(...(exact.length > 0 ? exact : candidates)));
}

const addDays = (date: string, days: number) =>
  new Date(Date.parse(`${date}T00:00:00Z`) + days * DAY_MS)
    .toISOString()
    .slice(0, 10);
const weekdayOf = (date: string) => new Date(`${date}T00:00:00Z`).getUTCDay();
const minutes = (time: string) => {
  const [hours, mins] = time.split(':').map(Number);
  return hours * 60 + mins;
};
const within = (hours: Hours, weekday: number, start: number, end: number) =>
  (hours[weekday] ?? []).some(
    ([from, to]) => minutes(from) <= start && end <= minutes(to),
  );

// ---------- Planned bookings ----------

export type PlannedStatus = 'CONFIRMED' | 'COMPLETED' | 'NO_SHOW' | 'CANCELLED';

export interface PlannedBooking {
  key: string;
  resource: ResourceKey;
  service: (typeof SERVICES)[number];
  customer: (typeof CUSTOMERS)[number];
  startAt: Date;
  endAt: Date;
  status: PlannedStatus;
  createdAt: Date;
  /** When the outcome or cancellation was recorded; null while CONFIRMED. */
  changedAt: Date | null;
}

export interface DemoPlan {
  anchorDate: string;
  block: { startAt: Date; endAt: Date };
  bookings: PlannedBooking[];
}

/**
 * Days from six before to five after the business's today. Past bookings
 * carry their outcome; today's depend on whether they already ended; future
 * ones are confirmed or cancelled ahead of notice. The team training blocks
 * the afternoon two days ahead, so nothing is planned inside it; earlier
 * editions' blocks and bookings are checked when inserting.
 */
export function planDemo(
  now: Date,
  timeZone: string,
  edition: string,
  anchor?: string,
): DemoPlan {
  const anchorDate = anchor ?? localStamp(now.getTime(), timeZone).slice(0, 10);
  const blockDate = addDays(anchorDate, 2);
  // The last three hours of a weekday, or the last two of a short weekend day.
  const [blockFrom, blockTo] =
    weekdayOf(blockDate) % 6 === 0 ? ['11:00', '13:00'] : ['15:00', '18:00'];
  const blockStart = minutes(blockFrom);
  const block = {
    startAt: zonedInstant(blockDate, blockFrom, timeZone),
    endAt: zonedInstant(blockDate, blockTo, timeZone),
  };
  const planned: PlannedBooking[] = [];
  let sequence = 0;
  for (let offset = -6; offset <= 5; offset++) {
    const date = addDays(anchorDate, offset);
    const weekday = weekdayOf(date);
    const templates = weekday % 6 === 0 ? SHORT_DAY : LONG_DAY;
    const wanted = offset < 0 ? 4 : offset === 0 ? 6 : 3 + (offset % 2);
    const first = ((offset + 6) * 2) % templates.length;
    // A stride coprime to both template counts (19 and 9) spreads the day's
    // bookings across the morning and the afternoon.
    const at = (n: number) => (first + n * 7) % templates.length;
    const picked = Array.from(
      { length: templates.length },
      (_, n) => [at(n), templates[at(n)]!] as const,
    )
      .filter(([, [resource, time, serviceKey]]) => {
        const service = SERVICES.find(({ key }) => key === serviceKey)!;
        const start = minutes(time);
        const end = start + service.duration;
        const hours = OWN_HOURS[resource] ?? TENANT_HOURS;
        if (!within(hours, weekday, start, end)) return false;
        return !(date === blockDate && end > blockStart);
      })
      .slice(0, wanted)
      .sort(([a], [b]) => a - b);

    for (const [index, [resource, time, serviceKey]] of picked) {
      const service = SERVICES.find(({ key }) => key === serviceKey)!;
      const startAt = zonedInstant(date, time, timeZone);
      const endAt = new Date(startAt.getTime() + service.duration * MINUTE_MS);
      const n = sequence++;
      const customer = CUSTOMERS[(n * 7) % CUSTOMERS.length]!;
      const recordedAt = new Date(endAt.getTime() + 10 * MINUTE_MS);
      let status: PlannedStatus;
      let createdAt: Date;
      let changedAt: Date | null = null;
      if (startAt <= now) {
        createdAt = new Date(startAt.getTime() - ((n % 3) + 1) * DAY_MS);
        const ended = recordedAt <= now;
        const lastOfYesterday = offset === -1 && index === picked.at(-1)![0];
        if (offset < 0 && n % 9 === 5) {
          status = 'CANCELLED';
          changedAt = new Date(createdAt.getTime() + 2 * 3_600_000);
        } else if (!ended || lastOfYesterday) {
          // Left for the team to close: pendingOperationalClose in the CRM.
          status = 'CONFIRMED';
        } else {
          status = n % 8 === 3 ? 'NO_SHOW' : 'COMPLETED';
          changedAt = recordedAt;
        }
      } else {
        // Created in the last days, always before now and before the start.
        createdAt = new Date(
          Math.min(
            now.getTime() - ((n % 5) + 3) * 3_600_000,
            startAt.getTime() - DAY_MS,
          ),
        );
        if (offset > 0 && n % 6 === 1) {
          status = 'CANCELLED';
          changedAt = new Date(createdAt.getTime() + 2 * 3_600_000);
        } else status = 'CONFIRMED';
      }
      planned.push({
        key: `e${edition}:booking:${offset}:${index}`,
        resource,
        service,
        customer,
        startAt,
        endAt,
        status,
        createdAt,
        changedAt,
      });
    }
  }
  return { anchorDate, block, bookings: planned };
}

// ---------- Provisioning ----------

export class DemoTenantError extends Error {
  override name = 'DemoTenantError';
}

export interface DemoTenantOptions {
  slug: string;
  /** Changes only the booking and exception keys: a new batch, see the docs. */
  edition?: string;
  now?: Date;
  /**
   * Passwords by account key (`staff`, `evaluador`), usually read from
   * DEMO_STAFF_PASSWORD and DEMO_EVALUATOR_PASSWORD. Never logged or returned.
   * An account without one is created without credential and cannot sign in.
   */
  passwords?: Partial<Record<AccountKey, string | undefined>>;
  /**
   * Replaces different base calendar hours with the dataset's and disables the
   * tenant policy's deposit (D-A). Without it, either one refuses the run.
   */
  adoptConfig?: boolean;
  /** Runs every check and write under the tenant lock, then rolls back. */
  dryRun?: boolean;
}

/**
 * SET: the user had no credential and got one now. EXISTING: it had one, left
 * untouched. ALIGNED: it was replaced to match the given password. UNCHANGED:
 * it already matched. NONE: no password was given (or none is stored).
 */
export type CredentialOutcome =
  'SET' | 'EXISTING' | 'ALIGNED' | 'UNCHANGED' | 'NONE';

export interface DemoConfigOutcome {
  hours: 'CREATED' | 'UNCHANGED' | 'REPLACED';
  deposit: 'CREATED' | 'UNCHANGED' | 'DISABLED';
}

export interface DemoTenantResult {
  tenantId: string;
  anchorDate: string;
  credentials: Record<AccountKey, CredentialOutcome>;
  /** With a dry run, everything below is what would have happened. */
  dryRun: boolean;
  config: DemoConfigOutcome;
  /** Legacy evaluator emails: deactivated in this run, or left as protected. */
  legacyEvaluators: { retired: string[]; protected: string[] };
  /** Delegable permission keys added to an already existing Evaluador role. */
  evaluatorPermissionsAdded: string[];
  /**
   * ACTIVE: the edition's training block is in effect. WITHDRAWN: it would
   * have covered current bookings, so it was recorded already removed.
   */
  trainingBlock: 'ACTIVE' | 'WITHDRAWN';
  created: {
    bookings: number;
    /** The resource already had a current booking at that time. */
    skippedOccupied: number;
    /** An active block of the base or the resource calendar covers it. */
    skippedBlocked: number;
    /** The service or the resource is deactivated. */
    skippedInactive: number;
  };
}

export async function provisionDemoTenant(
  pool: pg.Pool,
  {
    slug,
    edition = '1',
    now = new Date(),
    passwords = {},
    adoptConfig = false,
    dryRun = false,
  }: DemoTenantOptions,
): Promise<DemoTenantResult> {
  if (!/^[a-z0-9-]{1,32}$/.test(edition))
    throw new DemoTenantError('The edition must be 1-32 of [a-z0-9-].');
  // Hashed before the transaction so the tenant lock is not held for bcrypt.
  const hashes: Partial<Record<AccountKey, string>> = {};
  for (const account of ACCOUNTS) {
    const password = passwords[account.key];
    if (password === undefined || password === '') continue;
    if (Buffer.byteLength(password, 'utf8') > PASSWORD_MAX_UTF8_BYTES)
      throw new DemoTenantError(
        `${account.passwordVariable} must be at most ${PASSWORD_MAX_UTF8_BYTES} UTF-8 bytes.`,
      );
    hashes[account.key] = await hash(password, BCRYPT_COST);
  }
  const provisioned = runTransaction(pool, async (tx) => {
    // The API's tenant guard: serializes with every writer of this tenant.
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
      throw new DemoTenantError(
        `No tenant has the slug "${slug}". Create it first.`,
      );
    const tenantId = tenant.id;
    const id = (key: string) => demoId(tenantId, key);

    // Only completes a missing description; one the business chose stays.
    await tx
      .update(tenants)
      .set({ branding: BRANDING, updatedAt: now })
      .where(and(eq(tenants.id, tenantId), isNull(tenants.branding)));

    // Before the accounts: their role check ignores the members retired here.
    const legacy = await retireLegacyEvaluators(tx, tenantId, now);
    const { membershipIds, credentials, evaluatorPermissionsAdded } =
      await insertAccounts(
        tx,
        tenantId,
        id,
        hashes,
        passwords,
        legacy.retiredUserIds,
        now,
      );
    // The bookings are authored by the Staff membership.
    const actor = membershipIds.staff;
    await insertCatalog(tx, tenantId, id);
    const calendar = await insertCalendars(tx, tenantId, id, adoptConfig);
    const calendarId = calendar.id;
    const policy = await insertPolicy(tx, tenantId, id, adoptConfig, now);

    await tx
      .insert(customers)
      .values(
        CUSTOMERS.map(({ key, fullName, phone }) => ({
          id: id(key),
          tenantId,
          fullName,
          phone,
          createdAt: new Date(now.getTime() - 30 * DAY_MS),
          updatedAt: new Date(now.getTime() - 30 * DAY_MS),
        })),
      )
      .onConflictDoNothing();
    const presentCustomers = new Set(
      (
        await tx
          .select({ id: customers.id })
          .from(customers)
          .where(
            and(
              eq(customers.tenantId, tenantId),
              inArray(
                customers.id,
                CUSTOMERS.map(({ key }) => id(key)),
              ),
            ),
          )
      ).map((row) => row.id),
    );

    // An edition keeps the day of its first run. Its training exception
    // records it (always on the anchor plus two days), whether the block is in
    // effect or was withdrawn: running it again on any later day plans the
    // same bookings.
    const exceptionId = id(`e${edition}:exception:training`);
    const [previous] = await tx
      .select({
        startAt: availabilityExceptions.startAt,
        removedAt: availabilityExceptions.removedAt,
      })
      .from(availabilityExceptions)
      .where(eq(availabilityExceptions.id, exceptionId));
    const plan = planDemo(
      now,
      tenant.timezone,
      edition,
      previous &&
        addDays(
          localStamp(previous.startAt.getTime(), tenant.timezone).slice(0, 10),
          -2,
        ),
    );
    let trainingBlock: DemoTenantResult['trainingBlock'] = previous?.removedAt
      ? 'WITHDRAWN'
      : 'ACTIVE';
    if (!previous) {
      // The base calendar's block closes every resource: never put it on a
      // current booking. It is then kept only as a removed record, which the
      // CRM and availability ignore, so the edition still remembers its day.
      const covers = await occupied(
        tx,
        tenantId,
        null,
        plan.block.startAt,
        plan.block.endAt,
      );
      const recordedAt = new Date(now.getTime() - DAY_MS);
      trainingBlock = covers ? 'WITHDRAWN' : 'ACTIVE';
      await tx
        .insert(availabilityExceptions)
        .values({
          id: exceptionId,
          tenantId,
          calendarId,
          kind: 'BLOCK',
          startAt: plan.block.startAt,
          endAt: plan.block.endAt,
          reason: 'Capacitación del equipo',
          createdByMembershipId: actor,
          createdAt: recordedAt,
          updatedAt: recordedAt,
          removedAt: covers ? recordedAt : null,
          removedByMembershipId: covers ? actor : null,
        })
        .onConflictDoNothing();
    }

    // Only what the CRM could still book: an active service on an active
    // resource, outside every block in effect and every current booking.
    const activeServices = new Set(
      (
        await tx
          .select({ id: services.id })
          .from(services)
          .where(
            and(eq(services.tenantId, tenantId), eq(services.isActive, true)),
          )
      ).map((row) => row.id),
    );
    const activeResources = new Set(
      (
        await tx
          .select({ id: resources.id })
          .from(resources)
          .where(
            and(eq(resources.tenantId, tenantId), eq(resources.isActive, true)),
          )
      ).map((row) => row.id),
    );
    let created = 0;
    let skippedOccupied = 0;
    let skippedBlocked = 0;
    let skippedInactive = 0;
    for (const booking of plan.bookings) {
      const bookingId = id(booking.key);
      const customerId = id(booking.customer.key);
      if (!presentCustomers.has(customerId)) continue;
      const [existing] = await tx
        .select({ id: bookings.id })
        .from(bookings)
        .where(eq(bookings.id, bookingId));
      if (existing) continue;
      const serviceId = id(`service:${booking.service.key}`);
      const resourceId = id(`resource:${booking.resource}`);
      if (!activeServices.has(serviceId) || !activeResources.has(resourceId)) {
        skippedInactive++;
        continue;
      }
      if (
        await blocked(tx, tenantId, resourceId, booking.startAt, booking.endAt)
      ) {
        skippedBlocked++;
        continue;
      }
      if (
        await occupied(tx, tenantId, resourceId, booking.startAt, booking.endAt)
      ) {
        skippedOccupied++;
        continue;
      }
      await insertBooking(tx, {
        tenantId,
        bookingId,
        customerId,
        serviceId,
        resourceId,
        actor,
        booking,
        noticeSnapshot: policy.notice,
        collectionModeSnapshot: tenant.collectionMode,
        claimId: id(`${booking.key}:claim`),
        eventId: (n: number) => id(`${booking.key}:event:${n}`),
      });
      created++;
    }
    const result: DemoTenantResult = {
      tenantId,
      anchorDate: plan.anchorDate,
      credentials,
      dryRun,
      config: { hours: calendar.outcome, deposit: policy.outcome },
      legacyEvaluators: {
        retired: legacy.retired,
        protected: legacy.protected,
      },
      evaluatorPermissionsAdded,
      trainingBlock,
      created: {
        bookings: created,
        skippedOccupied,
        skippedBlocked,
        skippedInactive,
      },
    };
    if (dryRun) throw new DryRunRollback(result);
    return result;
  });
  try {
    return await provisioned;
  } catch (error) {
    if (error instanceof DryRunRollback) return error.result;
    throw error;
  }
}

/** Carries a dry run's report out of the transaction it rolls back. */
class DryRunRollback extends Error {
  constructor(readonly result: DemoTenantResult) {
    super('dry run');
  }
}

/**
 * Deactivates this tenant's memberships of the legacy evaluator emails. Other
 * tenants are never read or written, and nothing is deleted.
 */
async function retireLegacyEvaluators(
  tx: DatabaseTransaction,
  tenantId: string,
  now: Date,
) {
  const retired: string[] = [];
  const kept: string[] = [];
  const retiredUserIds = new Set<string>();
  for (const email of LEGACY_EVALUATOR_EMAILS) {
    const [member] = await tx
      .select({
        id: tenantMemberships.id,
        userId: tenantMemberships.userId,
        status: tenantMemberships.status,
        systemKey: roles.systemKey,
        isProtected: roles.isProtected,
      })
      .from(tenantMemberships)
      .innerJoin(users, eq(users.id, tenantMemberships.userId))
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
          sql`lower(${users.email}) = ${email.toLowerCase()}`,
        ),
      );
    if (!member) continue;
    if (member.systemKey || member.isProtected) {
      kept.push(email);
      continue;
    }
    retiredUserIds.add(member.userId);
    if (member.status === 'DEACTIVATED') continue;
    await tx
      .update(tenantMemberships)
      .set({ status: 'DEACTIVATED', deactivatedAt: now, updatedAt: now })
      .where(
        and(
          eq(tenantMemberships.tenantId, tenantId),
          eq(tenantMemberships.id, member.id),
        ),
      );
    retired.push(email);
  }
  return { retired, protected: kept, retiredUserIds };
}

/**
 * Staff and Evaluador. Validate the global user, membership and role before
 * setting a credential or using a membership. A role gets missing permissions
 * only when no other user has it: the seeded roles, and an existing Evaluador
 * role, which takes the missing delegable ones.
 */
async function insertAccounts(
  tx: DatabaseTransaction,
  tenantId: string,
  id: (key: string) => string,
  hashes: Partial<Record<AccountKey, string>>,
  passwords: NonNullable<DemoTenantOptions['passwords']>,
  retiredUserIds: ReadonlySet<string>,
  now: Date,
) {
  const catalog = await tx
    .select({
      id: permissions.id,
      key: permissions.key,
      isDelegable: permissions.isDelegable,
    })
    .from(permissions);
  const membershipIds = {} as Record<AccountKey, string>;
  const credentials = {} as Record<AccountKey, CredentialOutcome>;
  let evaluatorPermissionsAdded: string[] = [];
  for (const account of ACCOUNTS) {
    const wanted =
      account.permissions === 'DELEGABLE'
        ? catalog.filter(({ isDelegable }) => isDelegable)
        : catalog.filter(({ key }) =>
            (account.permissions as readonly string[]).includes(key),
          );
    if (
      wanted.length === 0 ||
      (account.permissions !== 'DELEGABLE' &&
        wanted.length !== account.permissions.length)
    )
      throw new DemoTenantError('Apply every migration before the demo data.');

    const passwordHash = hashes[account.key] ?? null;
    const [user] = await tx
      .select({
        id: users.id,
        credentialRef: users.credentialRef,
        status: users.status,
      })
      .from(users)
      .where(sql`lower(${users.email}) = ${account.email.toLowerCase()}`)
      // A membership insert in another tenant needs a FK lock on this user.
      .for('update');
    if (user && user.status !== 'ACTIVE')
      throw new DemoTenantError(
        `The demo account "${account.email}" is disabled.`,
      );
    const userId = user?.id ?? id(`user:${account.key}`);
    const memberships = user
      ? await tx
          .select({
            id: tenantMemberships.id,
            tenantId: tenantMemberships.tenantId,
            roleId: tenantMemberships.roleId,
            status: tenantMemberships.status,
          })
          .from(tenantMemberships)
          .where(eq(tenantMemberships.userId, userId))
      : [];
    if (memberships.some((row) => row.tenantId !== tenantId))
      throw new DemoTenantError(
        `The demo account "${account.email}" has a membership in another tenant.`,
      );
    const [membership] = memberships;
    if (membership && membership.status !== 'ACTIVE')
      throw new DemoTenantError(
        `The demo account "${account.email}" has an inactive membership.`,
      );

    const seededRoleId = id(`role:${account.key}`);
    const matchingRoles = await tx
      .select({
        id: roles.id,
        name: roles.name,
        systemKey: roles.systemKey,
        isProtected: roles.isProtected,
        isActive: roles.isActive,
      })
      .from(roles)
      .where(
        and(
          eq(roles.tenantId, tenantId),
          or(eq(roles.name, account.role), eq(roles.id, seededRoleId)),
        ),
      );
    const [existingRole] = matchingRoles;
    if (
      matchingRoles.length > 1 ||
      (existingRole && existingRole.name !== account.role)
    )
      throw new DemoTenantError(
        `The seeded role ID for "${account.role}" belongs to a differently named role.`,
      );
    if (
      existingRole &&
      (existingRole.systemKey ||
        existingRole.isProtected ||
        !existingRole.isActive)
    )
      throw new DemoTenantError(
        `The role "${account.role}" is a system, protected or inactive role.`,
      );
    const roleId = existingRole?.id ?? seededRoleId;
    if (membership && membership.roleId !== roleId)
      throw new DemoTenantError(
        `The demo account "${account.email}" has a membership with a different role; expected "${account.role}".`,
      );

    const assigned = new Set(
      existingRole
        ? (
            await tx
              .select({ id: rolePermissions.permissionId })
              .from(rolePermissions)
              .where(
                and(
                  eq(rolePermissions.tenantId, tenantId),
                  eq(rolePermissions.roleId, roleId),
                ),
              )
          ).map(({ id: permissionId }) => permissionId)
        : [],
    );
    if (
      account.permissions === 'DELEGABLE' &&
      catalog.some(({ id, isDelegable }) => !isDelegable && assigned.has(id))
    )
      throw new DemoTenantError(
        `The role "${account.role}" has a non-delegable permission.`,
      );
    const wantedIds = new Set(wanted.map(({ id }) => id));
    const missing = wanted.filter(({ id }) => !assigned.has(id));
    if (existingRole && (roleId !== seededRoleId || missing.length > 0)) {
      const members = await tx
        .select({ userId: tenantMemberships.userId })
        .from(tenantMemberships)
        .where(
          and(
            eq(tenantMemberships.tenantId, tenantId),
            eq(tenantMemberships.roleId, roleId),
          ),
        );
      // A retired legacy evaluator has no access and is not a teammate.
      if (
        members.some(
          (member) =>
            member.userId !== userId && !retiredUserIds.has(member.userId),
        )
      )
        throw new DemoTenantError(
          `The role "${account.role}" already has other members.`,
        );
    }
    if (
      [...assigned].some((permissionId) => !wantedIds.has(permissionId)) ||
      // Completing it broadens nobody else's access: the members check above.
      (account.permissions !== 'DELEGABLE' &&
        roleId !== seededRoleId &&
        missing.length > 0)
    )
      throw new DemoTenantError(
        `The role "${account.role}" does not have the expected permission set.`,
      );

    const stored = user?.credentialRef ?? null;
    let outcome: CredentialOutcome;
    if (stored === null) outcome = passwordHash ? 'SET' : 'NONE';
    else if (!account.alignCredential || !passwordHash) outcome = 'EXISTING';
    // The API only accepts bcrypt at its own cost, so another cost is not it.
    else
      outcome =
        stored.slice(3, 7) === `$${BCRYPT_COST}$` &&
        (await compare(passwords[account.key]!, stored))
          ? 'UNCHANGED'
          : 'ALIGNED';
    credentials[account.key] = outcome;

    if (!user) {
      await tx.insert(users).values({
        id: userId,
        email: account.email,
        fullName: account.fullName,
        credentialRef: passwordHash,
      });
    } else if (outcome === 'SET' || outcome === 'ALIGNED') {
      await tx
        .update(users)
        .set({ credentialRef: passwordHash, updatedAt: now })
        .where(eq(users.id, userId));
      // Like the operator reset: revoke only sessions not already revoked.
      if (outcome === 'ALIGNED')
        await tx
          .update(userSessions)
          .set({ revokedAt: now })
          .where(
            and(
              eq(userSessions.userId, userId),
              isNull(userSessions.revokedAt),
            ),
          );
    }

    if (!existingRole)
      await tx
        .insert(roles)
        .values({ id: roleId, tenantId, name: account.role });
    if (missing.length > 0)
      await tx.insert(rolePermissions).values(
        missing.map(({ id: permissionId }) => ({
          tenantId,
          roleId,
          permissionId,
        })),
      );
    if (account.permissions === 'DELEGABLE' && existingRole)
      evaluatorPermissionsAdded = missing.map(({ key }) => key).sort();

    const membershipId = membership?.id ?? id(`membership:${account.key}`);
    if (!membership)
      await tx
        .insert(tenantMemberships)
        .values({ id: membershipId, tenantId, userId, roleId });
    membershipIds[account.key] = membershipId;
  }
  return { membershipIds, credentials, evaluatorPermissionsAdded };
}

async function insertCatalog(
  tx: DatabaseTransaction,
  tenantId: string,
  id: (key: string) => string,
) {
  await tx
    .insert(services)
    .values(
      SERVICES.map(({ key, name, duration, price }) => ({
        id: id(`service:${key}`),
        tenantId,
        name,
        duration,
        price,
      })),
    )
    .onConflictDoNothing();
  await tx
    .insert(resources)
    .values(
      RESOURCES.map(({ key, name }, index) => ({
        id: id(`resource:${key}`),
        tenantId,
        name,
        kind: 'PROFESSIONAL' as const,
        preferenceOrder: index + 1,
      })),
    )
    .onConflictDoNothing();
  await tx
    .insert(serviceResources)
    .values(
      RESOURCES.flatMap((resource) =>
        resource.services.map((service) => ({
          tenantId,
          serviceId: id(`service:${service}`),
          resourceId: id(`resource:${resource.key}`),
        })),
      ),
    )
    .onConflictDoNothing();
}

const ruleRows = (
  tenantId: string,
  calendarId: string,
  hours: Hours,
  key: (weekday: number, n: number) => string,
) =>
  Object.entries(hours).flatMap(([weekday, windows]) =>
    windows.map(([startTime, endTime], n) => ({
      id: key(Number(weekday), n),
      tenantId,
      calendarId,
      weekday: Number(weekday),
      startTime,
      endTime,
    })),
  );

async function insertCalendars(
  tx: DatabaseTransaction,
  tenantId: string,
  id: (key: string) => string,
  adoptConfig: boolean,
) {
  // The operator console creates the TENANT calendar with the business.
  await tx
    .insert(availabilityCalendars)
    .values({ id: id('calendar:tenant'), tenantId, scope: 'TENANT' })
    .onConflictDoNothing();
  const [calendar] = await tx
    .select({ id: availabilityCalendars.id })
    .from(availabilityCalendars)
    .where(
      and(
        eq(availabilityCalendars.tenantId, tenantId),
        eq(availabilityCalendars.scope, 'TENANT'),
      ),
    );
  if (!calendar) throw new DemoTenantError('The tenant has no base calendar.');
  const rows = ruleRows(tenantId, calendar.id, TENANT_HOURS, (day, n) =>
    id(`rule:tenant:${day}:${n}`),
  );
  const baseRules = and(
    eq(availabilityRules.tenantId, tenantId),
    eq(availabilityRules.calendarId, calendar.id),
  );
  const current = await tx
    .select({
      weekday: availabilityRules.weekday,
      startTime: availabilityRules.startTime,
      endTime: availabilityRules.endTime,
    })
    .from(availabilityRules)
    .where(baseRules);
  // Compared by content: the CRM gives new ids when it saves the same hours.
  const signature = (list: typeof current) =>
    list
      .map(
        (rule) =>
          `${rule.weekday} ${rule.startTime.slice(0, 5)}-${rule.endTime.slice(0, 5)}`,
      )
      .sort()
      .join();
  let outcome: DemoConfigOutcome['hours'] = 'UNCHANGED';
  if (signature(current) !== signature(rows)) {
    // Bookings are planned on these hours: never mix them with other ones.
    if (current.length > 0 && !adoptConfig)
      throw new DemoTenantError(
        'The business calendar already has its own hours; use an empty demo tenant or set DEMO_ADOPT_CONFIG=true to replace them.',
      );
    outcome = current.length > 0 ? 'REPLACED' : 'CREATED';
    // Weekly rules are replaced as a whole, as the CRM's calendar admin does.
    await tx.delete(availabilityRules).where(baseRules);
    await tx.insert(availabilityRules).values(rows);
  }

  const gonzaloId = id('resource:gonzalo');
  await tx
    .insert(availabilityCalendars)
    .values({
      id: id('calendar:gonzalo'),
      tenantId,
      scope: 'RESOURCE',
      resourceId: gonzaloId,
    })
    .onConflictDoNothing();
  const [gonzalo] = await tx
    .select({ id: availabilityCalendars.id })
    .from(availabilityCalendars)
    .where(eq(availabilityCalendars.id, id('calendar:gonzalo')));
  if (!gonzalo)
    throw new DemoTenantError('Gonzalo already has another calendar.');
  await tx
    .insert(availabilityRules)
    .values(
      ruleRows(tenantId, gonzalo.id, GONZALO_HOURS, (day, n) =>
        id(`rule:gonzalo:${day}:${n}`),
      ),
    )
    .onConflictDoNothing();
  return { id: calendar.id, outcome };
}

async function insertPolicy(
  tx: DatabaseTransaction,
  tenantId: string,
  id: (key: string) => string,
  adoptConfig: boolean,
  now: Date,
) {
  // No deposit; cancellations up to two hours ahead; bookings 30 minutes ahead.
  const inserted = await tx
    .insert(bookingPolicies)
    .values({
      id: id('policy:tenant'),
      tenantId,
      scope: 'TENANT',
      notice: 120,
      bookingLead: 30,
      depositMode: 'DISABLED',
    })
    .onConflictDoNothing()
    .returning({ id: bookingPolicies.id });
  const tenantPolicy = and(
    eq(bookingPolicies.tenantId, tenantId),
    eq(bookingPolicies.scope, 'TENANT'),
  );
  const [policy] = await tx
    .select({
      notice: bookingPolicies.notice,
      depositMode: bookingPolicies.depositMode,
    })
    .from(bookingPolicies)
    .where(tenantPolicy);
  if (!policy) throw new DemoTenantError('The tenant policy was not stored.');
  let outcome: DemoConfigOutcome['deposit'] =
    inserted.length > 0 ? 'CREATED' : 'UNCHANGED';
  if ((policy.depositMode ?? 'DISABLED') !== 'DISABLED') {
    if (!adoptConfig)
      throw new DemoTenantError(
        'The demo bookings need a tenant policy without deposit; set DEMO_ADOPT_CONFIG=true to disable it.',
      );
    await tx
      .update(bookingPolicies)
      .set({ depositMode: 'DISABLED', depositValue: null, updatedAt: now })
      .where(tenantPolicy);
    outcome = 'DISABLED';
  }
  // 600 is the API's default notice when the policy leaves it unset.
  return { notice: policy.notice ?? 600, outcome };
}

/**
 * Any claim that still means a real visit or occupancy, on the resource or,
 * without one, on any resource of the tenant.
 */
export async function occupied(
  tx: DatabaseTransaction,
  tenantId: string,
  resourceId: string | null,
  startAt: Date,
  endAt: Date,
) {
  const [row] = await tx
    .select({ total: count() })
    .from(slotClaims)
    .innerJoin(
      bookings,
      and(
        eq(bookings.tenantId, slotClaims.tenantId),
        eq(bookings.id, slotClaims.bookingId),
      ),
    )
    .where(
      and(
        eq(slotClaims.tenantId, tenantId),
        resourceId ? eq(slotClaims.resourceId, resourceId) : undefined,
        lt(slotClaims.startAt, endAt),
        gt(slotClaims.endAt, startAt),
        notInArray(bookings.status, ['CANCELLED', 'EXPIRED']),
      ),
    );
  return row!.total > 0;
}

/**
 * An active BLOCK (not removed) of the base calendar, which applies to every
 * resource, or of the resource's own calendar, as availability reads them:
 * the demo's training and any block the team adds.
 */
async function blocked(
  tx: DatabaseTransaction,
  tenantId: string,
  resourceId: string,
  startAt: Date,
  endAt: Date,
) {
  const [row] = await tx
    .select({ total: count() })
    .from(availabilityExceptions)
    .innerJoin(
      availabilityCalendars,
      and(
        eq(availabilityCalendars.tenantId, availabilityExceptions.tenantId),
        eq(availabilityCalendars.id, availabilityExceptions.calendarId),
      ),
    )
    .where(
      and(
        eq(availabilityExceptions.tenantId, tenantId),
        eq(availabilityExceptions.kind, 'BLOCK'),
        isNull(availabilityExceptions.removedAt),
        isNull(availabilityCalendars.archivedAt),
        or(
          eq(availabilityCalendars.scope, 'TENANT'),
          eq(availabilityCalendars.resourceId, resourceId),
        ),
        lt(availabilityExceptions.startAt, endAt),
        gt(availabilityExceptions.endAt, startAt),
      ),
    );
  return row!.total > 0;
}

/** What `insertBooking` needs from a planned booking (demo or evaluation). */
export type BookingToInsert = Pick<
  PlannedBooking,
  'startAt' | 'endAt' | 'status' | 'createdAt' | 'changedAt'
> & { service: { price: string } };

export async function insertBooking(
  tx: DatabaseTransaction,
  input: {
    tenantId: string;
    bookingId: string;
    customerId: string;
    serviceId: string;
    resourceId: string;
    actor: string;
    booking: BookingToInsert;
    noticeSnapshot: number;
    collectionModeSnapshot: (typeof tenants.$inferSelect)['collectionMode'];
    claimId: string;
    eventId: (n: number) => string;
  },
) {
  const { tenantId, bookingId, actor, booking } = input;
  const { status, createdAt, changedAt } = booking;
  // createCrmBooking: CONFIRMED, CRM origin, no deposit, policy snapshots.
  await tx.insert(bookings).values({
    id: bookingId,
    tenantId,
    customerId: input.customerId,
    serviceId: input.serviceId,
    status,
    origin: 'CRM',
    agreedPrice: booking.service.price,
    requiredDeposit: null,
    noticeSnapshot: input.noticeSnapshot,
    depositRefundPolicySnapshot: null,
    collectionModeSnapshot: input.collectionModeSnapshot,
    createdByMembershipId: actor,
    cancelReason: status === 'CANCELLED' ? CANCEL_REASON : null,
    createdAt,
    updatedAt: changedAt ?? createdAt,
  });
  // The claim is the occupancy; an outcome or cancellation closes it the way
  // the outcome and cancellation repositories do (recorded after the end, so
  // no PRIVATE_REMAINDER is left).
  await tx.insert(slotClaims).values({
    id: input.claimId,
    tenantId,
    resourceId: input.resourceId,
    bookingId,
    kind: 'BOOKING',
    startAt: booking.startAt,
    endAt: booking.endAt,
    status: changedAt ? 'CLOSED' : 'ACTIVE',
    closedAt: changedAt,
    closeReason:
      status === 'CANCELLED' ? 'CUSTOMER_REQUEST' : changedAt ? status : null,
    createdAt,
  });
  await tx.insert(bookingEvents).values({
    id: input.eventId(0),
    tenantId,
    bookingId,
    eventType: 'CREATED',
    toStatus: 'CONFIRMED',
    actorKind: 'MEMBER',
    actorMembershipId: actor,
    occurredAt: createdAt,
    createdAt,
  });
  if (changedAt)
    await tx.insert(bookingEvents).values({
      id: input.eventId(1),
      tenantId,
      bookingId,
      eventType: status === 'CANCELLED' ? 'CANCELLED' : 'OUTCOME_RECORDED',
      fromStatus: 'CONFIRMED',
      toStatus: status,
      actorKind: 'MEMBER',
      actorMembershipId: actor,
      reason: status === 'CANCELLED' ? CANCEL_REASON : null,
      occurredAt: changedAt,
      createdAt: changedAt,
    });
}
