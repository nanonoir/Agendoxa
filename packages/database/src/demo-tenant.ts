import { createHash } from 'node:crypto';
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
  users,
} from './schema/index.js';

// Synthetic demo dataset for one existing tenant (see
// docs/references/demo-tenant.md). It writes rows the way the API's CRM
// commands would: CRM bookings without deposit, one BOOKING claim each, and
// the events of every status change. It never writes HOLDs, conversations,
// notices, payments, jobs or credentials, so nothing it inserts can be picked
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
const weekdays = [1, 2, 3, 4, 5].map((day) => [
  day,
  [
    ['09:00', '13:00'],
    ['14:00', '20:00'],
  ] as const,
]);
export const TENANT_HOURS: Hours = Object.fromEntries([
  ...weekdays,
  [6, [['09:00', '14:00']]],
  [0, [['10:00', '14:00']]],
]);
// Diego works Tuesday to Saturday on his own calendar.
export const DIEGO_HOURS: Hours = Object.fromEntries([
  ...[2, 3, 4, 5].map((day) => [
    day,
    [
      ['10:00', '14:00'],
      ['15:00', '19:00'],
    ],
  ]),
  [6, [['10:00', '14:00']]],
]);

export const SERVICES = [
  { key: 'corte', name: 'Corte clásico', duration: 30, price: '9000.00' },
  {
    key: 'corte-barba',
    name: 'Corte y barba',
    duration: 45,
    price: '13500.00',
  },
  { key: 'barba', name: 'Perfilado de barba', duration: 30, price: '6500.00' },
  { key: 'infantil', name: 'Corte infantil', duration: 30, price: '7500.00' },
  { key: 'color', name: 'Color y corte', duration: 90, price: '25000.00' },
] as const;
type ServiceKey = (typeof SERVICES)[number]['key'];

export const RESOURCES = [
  {
    key: 'martin',
    name: 'Martín',
    services: ['corte', 'corte-barba', 'barba', 'infantil', 'color'],
  },
  {
    key: 'lucia',
    name: 'Lucía',
    services: ['corte', 'corte-barba', 'infantil', 'color'],
  },
  {
    key: 'diego',
    name: 'Diego',
    services: ['corte', 'corte-barba', 'barba'],
  },
] as const;
type ResourceKey = (typeof RESOURCES)[number]['key'];

type Template = readonly [ResourceKey, string, ServiceKey];
const LONG_DAY: readonly Template[] = [
  ['martin', '09:30', 'corte'],
  ['lucia', '10:00', 'infantil'],
  ['diego', '10:30', 'barba'],
  ['martin', '11:00', 'corte-barba'],
  ['lucia', '14:30', 'corte'],
  ['diego', '15:30', 'corte'],
  ['martin', '16:00', 'color'],
  ['diego', '17:00', 'corte-barba'],
  ['lucia', '18:00', 'corte-barba'],
];
const SHORT_DAY: readonly Template[] = [
  ['martin', '10:00', 'corte'],
  ['lucia', '10:30', 'corte-barba'],
  ['diego', '11:00', 'barba'],
  ['martin', '12:00', 'infantil'],
  ['lucia', '12:30', 'color'],
];

const FIRST_NAMES = [
  'Agustina',
  'Bautista',
  'Camila',
  'Facundo',
  'Florencia',
  'Gonzalo',
  'Joaquín',
  'Julieta',
  'Lautaro',
  'Malena',
  'Mateo',
  'Micaela',
  'Nicolás',
  'Paula',
  'Ramiro',
  'Rocío',
  'Santiago',
  'Sofía',
  'Tomás',
  'Valentina',
  'Bruno',
  'Carolina',
  'Ignacio',
  'Lourdes',
];
const LAST_NAMES = [
  'Acosta',
  'Benítez',
  'Cabrera',
  'Domínguez',
  'Escobar',
  'Ferreyra',
  'Giménez',
  'Herrera',
  'Ibarra',
  'Juárez',
  'Ledesma',
  'Molina',
];
// The reserved fictional range +1 202 555 0100-0199, never a real number.
export const CUSTOMERS = FIRST_NAMES.map((first, index) => ({
  key: `customer:${index}`,
  fullName: `${first} ${LAST_NAMES[index % LAST_NAMES.length]}`,
  phone: `+12025550${100 + index}`,
}));

const STAFF = [
  {
    key: 'recepcion',
    fullName: 'Sofía Ruiz',
    role: 'Recepción',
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
    key: 'barbero',
    fullName: 'Martín Paz',
    role: 'Barbero',
    permissions: ['schedule.view', 'bookings.record_outcome'],
  },
] as const;

const BRANDING = 'Barbería de barrio: cortes clásicos, barba y color.';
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
  // The afternoon, or the last two hours of a short weekend day.
  const [blockFrom, blockTo] =
    weekdayOf(blockDate) % 6 === 0 ? ['12:00', '14:00'] : ['16:00', '20:00'];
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
    const picked = Array.from(
      { length: templates.length },
      (_, n) =>
        [
          (first + n) % templates.length,
          templates[(first + n) % templates.length]!,
        ] as const,
    )
      .filter(([, [resource, time, serviceKey]]) => {
        const service = SERVICES.find(({ key }) => key === serviceKey)!;
        const start = minutes(time);
        const end = start + service.duration;
        const hours = resource === 'diego' ? DIEGO_HOURS : TENANT_HOURS;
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
}

export interface DemoTenantResult {
  tenantId: string;
  anchorDate: string;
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
  { slug, edition = '1', now = new Date() }: DemoTenantOptions,
): Promise<DemoTenantResult> {
  if (!/^[a-z0-9-]{1,32}$/.test(edition))
    throw new DemoTenantError('The edition must be 1-32 of [a-z0-9-].');
  return runTransaction(pool, async (tx) => {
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

    const membershipIds = await insertStaff(tx, tenantId, slug, id);
    const actor = membershipIds.recepcion;
    await insertCatalog(tx, tenantId, id);
    const calendarId = await insertCalendars(tx, tenantId, id);
    const policy = await insertPolicy(tx, tenantId, id);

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
    return {
      tenantId,
      anchorDate: plan.anchorDate,
      trainingBlock,
      created: {
        bookings: created,
        skippedOccupied,
        skippedBlocked,
        skippedInactive,
      },
    };
  });
}

async function insertStaff(
  tx: DatabaseTransaction,
  tenantId: string,
  slug: string,
  id: (key: string) => string,
) {
  const keys = [...new Set(STAFF.flatMap((member) => member.permissions))];
  const catalog = await tx
    .select({ id: permissions.id, key: permissions.key })
    .from(permissions)
    .where(inArray(permissions.key, keys));
  if (catalog.length !== keys.length)
    throw new DemoTenantError('Apply every migration before the demo data.');
  const membershipIds = {} as Record<(typeof STAFF)[number]['key'], string>;
  for (const member of STAFF) {
    const userId = id(`user:${member.key}`);
    const roleId = id(`role:${member.key}`);
    const membershipId = id(`membership:${member.key}`);
    // No credential: these members exist to be shown, never to log in.
    await tx
      .insert(users)
      .values({
        id: userId,
        email: `${member.key}@${slug}.demo.example.com`,
        fullName: member.fullName,
        credentialRef: null,
      })
      .onConflictDoNothing();
    await tx
      .insert(roles)
      .values({ id: roleId, tenantId, name: member.role })
      .onConflictDoNothing();
    const [user] = await tx
      .select({ id: users.id })
      .from(users)
      .where(eq(users.id, userId));
    const [role] = await tx
      .select({ id: roles.id })
      .from(roles)
      .where(and(eq(roles.tenantId, tenantId), eq(roles.id, roleId)));
    if (!user || !role)
      throw new DemoTenantError(
        `The demo ${member.key} email or role name is already taken.`,
      );
    await tx
      .insert(rolePermissions)
      .values(
        catalog
          .filter(({ key }) =>
            (member.permissions as readonly string[]).includes(key),
          )
          .map(({ id: permissionId }) => ({ tenantId, roleId, permissionId })),
      )
      .onConflictDoNothing();
    await tx
      .insert(tenantMemberships)
      .values({ id: membershipId, tenantId, userId, roleId })
      .onConflictDoNothing();
    membershipIds[member.key] = membershipId;
  }
  return membershipIds;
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
  const foreign = await tx
    .select({ total: count() })
    .from(availabilityRules)
    .where(
      and(
        eq(availabilityRules.tenantId, tenantId),
        eq(availabilityRules.calendarId, calendar.id),
        notInArray(
          availabilityRules.id,
          rows.map((row) => row.id),
        ),
      ),
    );
  // Bookings are planned on these hours: never mix them with other ones.
  if (foreign[0]!.total > 0)
    throw new DemoTenantError(
      'The business calendar already has its own hours; use an empty demo tenant.',
    );
  await tx.insert(availabilityRules).values(rows).onConflictDoNothing();

  const diegoId = id('resource:diego');
  await tx
    .insert(availabilityCalendars)
    .values({
      id: id('calendar:diego'),
      tenantId,
      scope: 'RESOURCE',
      resourceId: diegoId,
    })
    .onConflictDoNothing();
  const [diego] = await tx
    .select({ id: availabilityCalendars.id })
    .from(availabilityCalendars)
    .where(eq(availabilityCalendars.id, id('calendar:diego')));
  if (!diego) throw new DemoTenantError('Diego already has another calendar.');
  await tx
    .insert(availabilityRules)
    .values(
      ruleRows(tenantId, diego.id, DIEGO_HOURS, (day, n) =>
        id(`rule:diego:${day}:${n}`),
      ),
    )
    .onConflictDoNothing();
  return calendar.id;
}

async function insertPolicy(
  tx: DatabaseTransaction,
  tenantId: string,
  id: (key: string) => string,
) {
  // No deposit; cancellations up to two hours ahead; bookings 30 minutes ahead.
  await tx
    .insert(bookingPolicies)
    .values({
      id: id('policy:tenant'),
      tenantId,
      scope: 'TENANT',
      notice: 120,
      bookingLead: 30,
      depositMode: 'DISABLED',
    })
    .onConflictDoNothing();
  const [policy] = await tx
    .select({
      notice: bookingPolicies.notice,
      depositMode: bookingPolicies.depositMode,
      depositRefundPolicy: bookingPolicies.depositRefundPolicy,
    })
    .from(bookingPolicies)
    .where(
      and(
        eq(bookingPolicies.tenantId, tenantId),
        eq(bookingPolicies.scope, 'TENANT'),
      ),
    );
  if (!policy || (policy.depositMode ?? 'DISABLED') !== 'DISABLED')
    throw new DemoTenantError(
      'The demo bookings need a tenant policy without deposit.',
    );
  // 600 is the API's default notice when the policy leaves it unset.
  return { notice: policy.notice ?? 600 };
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
