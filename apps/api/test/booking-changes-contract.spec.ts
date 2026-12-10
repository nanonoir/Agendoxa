import { readFileSync } from 'node:fs';
import {
  bookingDetailSchema,
  cancelBookingRequestSchema,
  problemSchema,
  rescheduleBookingRequestSchema,
  rescheduleResultSchema,
} from '@agendoxa/shared';

const schemas = {
  BookingDetail: bookingDetailSchema,
  CancelBookingRequest: cancelBookingRequestSchema,
  Problem: problemSchema,
  RescheduleBookingRequest: rescheduleBookingRequestSchema,
  RescheduleResult: rescheduleResultSchema,
};

type Fixture = { schema: keyof typeof schemas; value: unknown };

const fixtures = JSON.parse(
  readFileSync(
    new URL(
      '../../../packages/shared/fixtures/booking-changes.examples.json',
      import.meta.url,
    ),
    'utf8',
  ),
) as Record<'valid' | 'invalid', Record<string, Fixture>>;

describe('RES-04a CRM contract', () => {
  it.each(Object.entries(fixtures.valid))(
    'accepts %s',
    (_name, { schema, value }) => {
      expect(schemas[schema].parse(value)).toEqual(value);
    },
  );

  it.each(Object.entries(fixtures.invalid))(
    'rejects %s',
    (_name, { schema, value }) => {
      expect(schemas[schema].safeParse(value).success).toBe(false);
    },
  );

  it('keeps the source in the no-op and does not expose a moved slot for a conflict', () => {
    const noOp = rescheduleResultSchema.parse(
      fixtures.valid.rescheduleNoOp?.value,
    );
    const rejected = problemSchema.parse(fixtures.valid.occupiedTarget?.value);
    const current = noOp.booking.booking;
    expect(noOp.previousSlot).toEqual({
      resourceId: current.resource.id,
      startAt: current.startAt,
      endAt: current.endAt,
    });
    expect(noOp.lateChange).toBe(false);
    expect(rejected).toMatchObject({ status: 409, reason: 'slot_unavailable' });
    expect(rejected).not.toHaveProperty('booking');
  });
});
