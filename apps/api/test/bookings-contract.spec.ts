import { readFileSync } from 'node:fs';
import {
  bookingDetailSchema,
  bookingEventListSchema,
  bookingEventSchema,
  bookingListQuerySchema,
  bookingPageSchema,
  bookingStatusSchema,
  confirmedCrmBookingWithoutDepositSchema,
  createCrmBookingWithoutDepositRequestSchema,
  problemSchema,
  type BookingDetail,
  type BookingEventList,
  type BookingPage,
  type CreateCrmBookingWithoutDepositRequest,
} from '@agendoxa/shared';

// Proposal of OPE-02 (#98) for RES-03 (#92): the shared booking fixtures must
// keep matching the exported schemas the CRM mock and the API will use.
const read = (name: string): unknown =>
  JSON.parse(
    readFileSync(
      new URL(`../../../packages/shared/fixtures/${name}`, import.meta.url),
      'utf8',
    ),
  );
type Examples<T> = Record<string, { value: T }>;
const data = read('bookings.examples.json') as {
  tenantId: string;
  foreignTenantId: string;
  queries: Record<string, Record<string, unknown>>;
  responses: Examples<unknown> & {
    firstPage: { value: BookingPage };
    lastPage: { value: BookingPage };
    byCustomer: { value: BookingPage };
    detail: { value: BookingDetail };
    events: { value: BookingEventList };
    whatsappDetail: { value: BookingDetail };
    whatsappEvents: { value: BookingEventList };
  };
  createRequests: Examples<CreateCrmBookingWithoutDepositRequest>;
  createResponses: Examples<BookingDetail>;
  problems: Examples<unknown>;
};
const { responses } = data;

describe('OPE-02 booking contracts', () => {
  it('validates the booking fixtures with the exported schemas', () => {
    for (const key of ['firstPage', 'lastPage', 'byCustomer', 'empty']) {
      const page = responses[key]?.value;
      expect(bookingPageSchema.parse(page), key).toEqual(page);
    }
    for (const key of ['detail', 'whatsappDetail']) {
      const detail = responses[key]?.value;
      expect(bookingDetailSchema.parse(detail), key).toEqual(detail);
    }
    for (const key of ['events', 'whatsappEvents']) {
      const events = responses[key]?.value;
      expect(bookingEventListSchema.parse(events), key).toEqual(events);
    }
    for (const [key, { value }] of Object.entries(data.problems)) {
      expect(problemSchema.parse(value), key).toEqual(value);
    }
  });

  it('accepts the list queries and rejects reversed, unknown or out-of-range filters', () => {
    const { firstPage, lastPage, byCustomer, empty, reversed } = data.queries;
    for (const query of [firstPage, lastPage, empty]) {
      expect(bookingListQuerySchema.parse(query)).toMatchObject({
        ...query,
        limit: Number(query?.limit ?? 25),
        status: [],
        sort: 'startAt',
      });
    }
    expect(bookingListQuerySchema.parse(byCustomer)).toEqual({
      ...byCustomer,
      limit: 25,
    });
    expect(bookingListQuerySchema.parse({ status: 'HOLD' }).status).toEqual([
      'HOLD',
    ]);

    expect(
      bookingListQuerySchema.safeParse(reversed).error?.issues,
    ).toMatchObject([{ path: ['to'] }]);
    expect(problemSchema.parse(data.problems.validation?.value).errors).toEqual(
      [{ path: '/to', message: 'Must be later than from' }],
    );
    for (const invalid of [
      { limit: '0' },
      { limit: '101' },
      { sort: 'endAt' },
      { status: 'PENDING' },
      { query: 'Lucía' },
    ]) {
      expect(bookingListQuerySchema.safeParse(invalid).success).toBe(false);
    }
  });

  it('pages every status in start order, with a cursor only before the last page', () => {
    const first = responses.firstPage.value;
    const last = responses.lastPage.value;
    const items = [...first.items, ...last.items];
    const starts = items.map(({ startAt }) => startAt);

    expect(first.nextCursor).toBe(data.queries.lastPage?.cursor);
    expect(last.nextCursor).toBeNull();
    expect(first.items).toHaveLength(Number(data.queries.firstPage?.limit));
    expect(new Set(items.map(({ id }) => id)).size).toBe(items.length);
    expect(starts).toEqual([...starts].sort());
    expect(new Set(items.map(({ status }) => status))).toEqual(
      new Set(bookingStatusSchema.options),
    );

    const own = responses.byCustomer.value.items;
    expect(own.length).toBeGreaterThan(1);
    expect(
      own.every(
        ({ customer }) => customer.id === data.queries.byCustomer?.customerId,
      ),
    ).toBe(true);
    expect(own.map(({ startAt }) => startAt)).toEqual(
      own
        .map(({ startAt }) => startAt)
        .sort()
        .reverse(),
    );
  });

  it('orders each history and ends it in the booking status', () => {
    for (const [detail, events] of [
      [responses.detail.value, responses.events.value],
      [responses.whatsappDetail.value, responses.whatsappEvents.value],
    ] as const) {
      const times = events.items.map(({ occurredAt }) => occurredAt);
      expect(times).toEqual([...times].sort());
      expect(events.items.at(-1)?.toStatus).toBe(detail.booking.status);
    }
    expect(
      responses.whatsappEvents.value.items.map(
        ({ lateChangeKind }) => lateChangeKind,
      ),
    ).toContain('LATE_RESCHEDULE');
  });

  it('rejects an empty history: creating a booking always writes CREATED', () => {
    expect(
      bookingEventListSchema.safeParse({ items: [] }).error?.issues,
    ).toMatchObject([{ code: 'too_small', path: ['items'] }]);
  });

  it('starts every fixture history with CREATED and a null fromStatus', () => {
    // A history is any list response without a cursor; pages carry one.
    const histories = Object.entries(responses).filter(
      ([, { value }]) =>
        typeof value === 'object' &&
        value !== null &&
        'items' in value &&
        !('nextCursor' in value),
    );

    expect(histories.map(([key]) => key).sort()).toEqual([
      'events',
      'whatsappEvents',
    ]);
    for (const [key, { value }] of histories) {
      const { items } = bookingEventListSchema.parse(value);
      expect(items[0], key).toMatchObject({
        eventType: 'CREATED',
        fromStatus: null,
      });
    }
  });

  it('names a membership only for a MEMBER actor', () => {
    const [created] = responses.events.value.items;
    expect(created?.actorKind).toBe('MEMBER');

    for (const actor of [
      { actorKind: 'MEMBER', actorMembershipId: null },
      { actorKind: 'AI', actorMembershipId: created?.actorMembershipId },
    ]) {
      expect(
        bookingEventSchema.safeParse({ ...created, ...actor }).error?.issues,
      ).toMatchObject([{ path: ['actorMembershipId'] }]);
    }
  });

  it('answers a no-deposit creation with a confirmed BookingDetail', () => {
    const created = [
      read('create-crm-booking.success.json'),
      ...Object.values(data.createResponses).map(({ value }) => value),
    ];
    for (const detail of created) {
      expect(bookingDetailSchema.parse(detail)).toEqual(detail);
      expect(confirmedCrmBookingWithoutDepositSchema.parse(detail)).toEqual(
        detail,
      );
    }
    for (const [key, { value }] of Object.entries(data.createRequests)) {
      expect(
        createCrmBookingWithoutDepositRequestSchema.parse(value),
        key,
      ).toEqual(value);
    }
  });

  it('returns the backend-assigned resource and records an acknowledged block', () => {
    const { anyResource, blockedCustomer, blockedAcknowledged } =
      data.createRequests;
    const assigned = data.createResponses.anyResource?.value.booking;

    expect(anyResource?.value.resourceId).toBeNull();
    expect(assigned?.resource.id).toEqual(expect.any(String));
    expect(assigned?.startAt).toBe(anyResource?.value.startAt);

    expect(blockedCustomer?.value.acknowledgeBlockedCustomer).toBeUndefined();
    expect(blockedAcknowledged?.value.acknowledgeBlockedCustomer).toBe(true);
    expect(
      data.createResponses.blockedAcknowledged?.value.blockedException,
    ).toBe(true);
  });

  it('maps each creation refusal to its CON-02 status, code and reason', () => {
    const expected = {
      customerBlocked: [422, 'customer_blocked_requires_acknowledgement'],
      depositRequired: [422, 'deposit_required'],
      bookingLeadNotMet: [422, 'booking_lead_not_met'],
      outsideOpenHours: [422, 'outside_open_hours'],
      slotUnavailable: [409, 'slot_unavailable'],
      idempotencyKeyReused: [409, 'idempotency_key_reused'],
      resourceBusy: [409, 'resource_busy'],
    } as const;
    for (const [key, [status, reason]] of Object.entries(expected)) {
      expect(data.problems[key]?.value, key).toMatchObject({
        status,
        code: status === 422 ? 'rule_violation' : 'conflict',
        reason,
      });
    }
  });

  it('hides another tenant behind a 404 without a reason', () => {
    expect(data.foreignTenantId).not.toBe(data.tenantId);
    const notFound = problemSchema.parse(data.problems.notFound?.value);
    expect(notFound).toMatchObject({ status: 404, code: 'not_found' });
    expect(notFound.reason).toBeUndefined();
  });
});
