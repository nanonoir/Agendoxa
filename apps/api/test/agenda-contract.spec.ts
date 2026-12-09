import { readFileSync } from 'node:fs';
import {
  agendaQuerySchema,
  agendaViewSchema,
  bookingSummarySchema,
  problemSchema,
  type AgendaView,
  type BookingStatus,
  type BookingSummary,
} from '@agendoxa/shared';

// Proposal of OPE-01 (#97) for RES-03 (#92): the shared agenda fixture must
// keep matching the exported schemas the CRM mock and the API will use.
const fixture = new URL(
  '../../../packages/shared/fixtures/agenda.json',
  import.meta.url,
);
const data = JSON.parse(readFileSync(fixture, 'utf8')) as {
  agenda: AgendaView;
  emptyAgenda: AgendaView;
  excludedBookings: BookingSummary[];
  query: unknown;
  resourceQuery: unknown;
  rangeTooLargeQuery: unknown;
  problems: Record<string, unknown>;
};

describe('OPE-01 agenda contracts', () => {
  it('validates the agenda fixtures with the exported schemas', () => {
    for (const key of ['agenda', 'emptyAgenda'] as const) {
      expect(agendaViewSchema.parse(data[key]), key).toEqual(data[key]);
    }
    for (const booking of data.excludedBookings) {
      expect(bookingSummarySchema.parse(booking)).toEqual(booking);
    }
    for (const [key, problem] of Object.entries(data.problems)) {
      expect(problemSchema.parse(problem), key).toEqual(problem);
    }
  });

  it('never lists cancelled or expired bookings in the agenda', () => {
    const omitted: BookingStatus[] = ['CANCELLED', 'EXPIRED'];
    const listed = new Set(data.agenda.bookings.map(({ status }) => status));

    expect(data.excludedBookings.map(({ status }) => status).sort()).toEqual(
      omitted,
    );
    expect(omitted.filter((status) => listed.has(status))).toEqual([]);
    expect([...listed].sort()).toEqual([
      'COMPLETED',
      'CONFIRMED',
      'HOLD',
      'NO_SHOW',
      'PENDING_PAYMENT_REVIEW',
    ]);
  });

  it('covers the derived conditions the agenda highlights', () => {
    const { bookings, exceptions, resources } = data.agenda;
    const hold = bookings.find(({ status }) => status === 'HOLD');

    expect(hold?.holdExpiresAt).not.toBeNull();
    expect(
      bookings.filter(({ pendingOperationalClose }) => pendingOperationalClose),
    ).toHaveLength(1);
    expect(exceptions.map(({ kind }) => kind).sort()).toEqual([
      'BLOCK',
      'OPENING',
    ]);
    expect(resources).toHaveLength(3);
    expect(data.emptyAgenda.bookings).toEqual([]);
  });

  it('accepts the agenda queries and caps the range at 14 days', () => {
    expect(agendaQuerySchema.parse(data.query)).toEqual({
      ...(data.query as object),
      resourceId: [],
    });
    expect(agendaQuerySchema.parse(data.resourceQuery)).toEqual(
      data.resourceQuery,
    );

    const result = agendaQuerySchema.safeParse(data.rangeTooLargeQuery);
    expect(result.success).toBe(false);
    expect(result.error?.issues).toEqual([
      expect.objectContaining({
        path: ['to'],
        params: { reason: 'range_too_large' },
      }),
    ]);
    expect(data.problems.rangeTooLarge).toMatchObject({
      status: 400,
      code: 'validation',
      reason: 'range_too_large',
    });
  });

  // Proposal of OPE-01, to confirm with Gonza and Nahuel.
  it('places each exception on a listed resource or on the tenant calendar', () => {
    const { exceptions, resources } = data.agenda;
    const listed = new Set(resources.map(({ id }) => id));

    expect(
      exceptions.every(
        ({ resourceId }) => resourceId === null || listed.has(resourceId),
      ),
    ).toBe(true);
    expect(exceptions.map(({ resourceId }) => resourceId === null)).toEqual([
      false,
      true,
    ]);
  });
});
