import { readFileSync } from 'node:fs';
import {
  confirmedCrmBookingWithoutDepositSchema,
  createCrmBookingWithoutDepositRequestSchema,
} from '@agendoxa/shared';

const readFixture = (name: string): unknown =>
  JSON.parse(
    readFileSync(
      new URL(
        `../../../../../packages/shared/fixtures/${name}`,
        import.meta.url,
      ),
      'utf8',
    ),
  );

describe('CRM booking without a deposit (RES-01 / CON-02)', () => {
  it('accepts the walk-in example in the OpenAPI contract', () => {
    const fixture = readFixture('create-crm-booking.request.json');
    expect(createCrmBookingWithoutDepositRequestSchema.parse(fixture)).toEqual(
      fixture,
    );
  });

  it('accepts an existing customer and the request for automatic resource selection', () => {
    const request = createCrmBookingWithoutDepositRequestSchema.parse(
      readFixture('create-crm-booking.request.json'),
    );
    expect(
      createCrmBookingWithoutDepositRequestSchema.safeParse({
        ...request,
        customer: { customerId: 'e2a4c6e8-0b2d-4f6a-8c0e-2a4c6e8a0b2d' },
        resourceId: null,
      }).success,
    ).toBe(true);
  });

  it('accepts millisecond precision at the start of a booking', () => {
    const request = createCrmBookingWithoutDepositRequestSchema.parse(
      readFixture('create-crm-booking.request.json'),
    );
    expect(
      createCrmBookingWithoutDepositRequestSchema.parse({
        ...request,
        startAt: '2026-11-10T18:00:00.001Z',
      }).startAt,
    ).toBe('2026-11-10T18:00:00.001Z');
  });

  it.each([
    { startAt: '2026-11-10T18:00:00.000001Z' },
    { startAt: '2026-02-30T15:00:00Z' },
    { endAt: '2026-11-10T13:30:00Z' },
    { price: '1.00' },
    { startAt: '2026-11-10T10:00:00-03:00' },
    { startAt: '2026-11-10T13:00Z' },
    { attendeePhone: '1155555555' },
    { depositException: {} },
    {
      customer: {
        customerId: 'e2a4c6e8-0b2d-4f6a-8c0e-2a4c6e8a0b2d',
        newCustomer: { fullName: 'Juan Pérez' },
      },
    },
  ])('refuses unsupported or invalid request fields (%o)', (fields) => {
    const request = createCrmBookingWithoutDepositRequestSchema.parse(
      readFixture('create-crm-booking.request.json'),
    );
    expect(
      createCrmBookingWithoutDepositRequestSchema.safeParse({
        ...request,
        ...fields,
      }).success,
    ).toBe(false);
  });

  it('accepts the confirmed booking detail with no deposit', () => {
    const fixture = readFixture('create-crm-booking.success.json');
    expect(confirmedCrmBookingWithoutDepositSchema.parse(fixture)).toEqual(
      fixture,
    );
  });

  it('refuses a response that carries a deposit requirement', () => {
    const result = confirmedCrmBookingWithoutDepositSchema.parse(
      readFixture('create-crm-booking.success.json'),
    );
    expect(
      confirmedCrmBookingWithoutDepositSchema.safeParse({
        ...result,
        booking: { ...result.booking, requiredDeposit: '1000.00' },
      }).success,
    ).toBe(false);
  });
});
