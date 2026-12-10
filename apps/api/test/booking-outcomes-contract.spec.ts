import { readFileSync } from 'node:fs';
import {
  bookingDetailSchema,
  bookingEventListSchema,
  correctOutcomeRequestSchema,
  problemSchema,
  recordOutcomeRequestSchema,
  remainderWalkInRequestSchema,
} from '@agendoxa/shared';

type Examples = Record<string, { value: unknown }>;

const fixtures = JSON.parse(
  readFileSync(
    new URL(
      '../../../packages/shared/fixtures/booking-outcomes.examples.json',
      import.meta.url,
    ),
    'utf8',
  ),
) as {
  bookingId: string;
  recordRequests: Examples;
  correctionRequests: Examples;
  walkInRequests: Examples & { newCustomerWithoutPhone: { value: object } };
  walkInPaymentContractExamples: Examples;
  responses: Examples;
  history: Examples;
  problems: Examples;
};

const walkIn = fixtures.walkInRequests.newCustomerWithoutPhone.value;
const outcome = { outcome: 'COMPLETED' };
const allocation = { paymentId: fixtures.bookingId, amount: '2000.00' };

describe('RES-04b booking outcome contracts', () => {
  it.each([
    ['record requests', recordOutcomeRequestSchema, fixtures.recordRequests],
    [
      'correction requests',
      correctOutcomeRequestSchema,
      fixtures.correctionRequests,
    ],
    ['walk-in requests', remainderWalkInRequestSchema, fixtures.walkInRequests],
    [
      'payment inputs',
      remainderWalkInRequestSchema,
      fixtures.walkInPaymentContractExamples,
    ],
    ['booking details', bookingDetailSchema, fixtures.responses],
    ['booking history', bookingEventListSchema, fixtures.history],
    ['problem responses', problemSchema, fixtures.problems],
  ] as const)(
    'accepts the %s fixtures unchanged',
    (_name, schema, examples) => {
      for (const [key, { value }] of Object.entries(examples)) {
        expect(schema.parse(value), key).toEqual(value);
      }
    },
  );

  it('limits outcome requests to the current OpenAPI fields and statuses', () => {
    for (const value of [
      {},
      { outcome: 'CONFIRMED' },
      { ...outcome, finishedAt: '2026-12-12T13:10:00Z' },
      { ...outcome, expectedSourceSlot: {} },
    ]) {
      expect(recordOutcomeRequestSchema.safeParse(value).success).toBe(false);
    }
  });

  it('requires a correction reason of 1–500 characters with no extra fields', () => {
    const reason = '🙂'.repeat(500);
    expect(
      correctOutcomeRequestSchema.parse({ ...outcome, reason }).reason,
    ).toBe(reason);
    for (const value of [
      outcome,
      { ...outcome, reason: '' },
      { ...outcome, reason: ' \t ' },
      { ...outcome, reason: 'Reason\u0000' },
      { ...outcome, reason: null },
      { ...outcome, reason: reason + 'a' },
      { ...outcome, reason: 'Updated', expectedOutcome: 'NO_SHOW' },
    ]) {
      expect(correctOutcomeRequestSchema.safeParse(value).success).toBe(false);
    }
  });

  it('reuses the CRM customer input and selects the resource from the original booking', () => {
    const fullName = '🙂'.repeat(120);
    const request = {
      ...walkIn,
      customer: { newCustomer: { fullName, phone: null } },
      attendeeName: fullName,
    };
    expect(remainderWalkInRequestSchema.parse(request)).toEqual(request);
    for (const value of [
      { ...walkIn, resourceId: fixtures.bookingId },
      { ...walkIn, attendeePhone: null },
      { ...walkIn, startAt: '2026-12-12T13:25:00.0001Z' },
      {
        ...walkIn,
        customer: {
          customerId: fixtures.bookingId,
          newCustomer: { fullName: 'Ana' },
        },
      },
      { ...request, attendeeName: fullName + 'a' },
    ]) {
      expect(remainderWalkInRequestSchema.safeParse(value).success).toBe(false);
    }
  });

  it('matches the deposit input constraints while payments are deferred', () => {
    for (const value of [
      {
        ...walkIn,
        deposit: { allocations: [allocation] },
        depositException: {},
      },
      { ...walkIn, deposit: {} },
      { ...walkIn, deposit: { allocations: [] } },
      {
        ...walkIn,
        deposit: { allocations: Array.from({ length: 11 }, () => allocation) },
      },
      {
        ...walkIn,
        deposit: { allocations: [{ ...allocation, amount: '0.00' }] },
      },
      { ...walkIn, deposit: { declaredAmount: '2000.00' } },
      {
        ...walkIn,
        deposit: { allocations: [allocation], declaredAmount: null },
      },
      {
        ...walkIn,
        deposit: {
          evidence: { text: 'Transfer', uploadId: fixtures.bookingId },
        },
      },
      { ...walkIn, depositException: { reason: 'a'.repeat(501) } },
    ]) {
      expect(remainderWalkInRequestSchema.safeParse(value).success).toBe(false);
    }
  });
});
