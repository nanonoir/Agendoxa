import { readFileSync } from 'node:fs';
import {
  freeSlotListSchema,
  freeSlotSchema,
  freeSlotsQuerySchema,
  problemSchema,
  uuidSchema,
  type FreeSlotsQuery,
} from '@agendoxa/shared';
import { parseRequest } from '../src/platform/http/request-validation.js';

const fixture = new URL(
  '../../../packages/shared/fixtures/free-slots.examples.json',
  import.meta.url,
);
const data = JSON.parse(readFileSync(fixture, 'utf8')) as {
  tenantId: string;
  now: string;
  bookingLeadMinutes: number;
  queries: Record<
    | 'any'
    | 'specific'
    | 'empty'
    | 'crossMidnight'
    | 'maxRange'
    | 'rangeTooLarge'
    | 'reversed',
    FreeSlotsQuery
  >;
  responses: Record<string, { value: unknown }>;
  problems: Record<string, { value: unknown }>;
};

describe('RES-02 free-slots contract', () => {
  it('accepts the fixture queries, including a single resource and 14 inclusive dates', () => {
    expect(uuidSchema.parse(data.tenantId)).toBe(data.tenantId);
    const { any, specific, empty, crossMidnight, maxRange } = data.queries;
    for (const query of [any, specific, empty, crossMidnight, maxRange]) {
      expect(freeSlotsQuerySchema.parse(query)).toEqual(query);
    }
  });

  it('uses the standard reason for a 15-day range and no reason for reversed dates', () => {
    expect(() =>
      parseRequest(freeSlotsQuerySchema, data.queries.rangeTooLarge, ''),
    ).toThrow(
      expect.objectContaining({
        reason: 'range_too_large',
        issues: problemSchema.parse(data.problems.rangeTooLarge?.value).errors,
      }),
    );
    expect(() =>
      parseRequest(freeSlotsQuerySchema, data.queries.reversed, ''),
    ).toThrow(
      expect.objectContaining({
        reason: undefined,
        issues: problemSchema.parse(data.problems.validation?.value).errors,
      }),
    );
  });

  it.each([
    { resourceId: [data.queries.specific.resourceId] },
    { resourceId: null },
    { resourceId: 'bad-id' },
    { serviceId: undefined },
    { from: undefined },
    { to: '2026-02-30' },
    { tenantId: data.tenantId },
  ])('rejects unsupported query fields or values %j', (override) => {
    expect(
      freeSlotsQuerySchema.safeParse({ ...data.queries.any, ...override })
        .success,
    ).toBe(false);
  });

  it('accepts only the free-slot projection, including an empty response', () => {
    for (const [name, { value }] of Object.entries(data.responses)) {
      expect(freeSlotListSchema.parse(value), name).toEqual(value);
    }

    const any = freeSlotListSchema.parse(data.responses.any?.value);
    const specific = freeSlotListSchema.parse(data.responses.specific?.value);
    expect(specific.items).toEqual(
      any.items.filter(
        (item) => item.resourceId === data.queries.specific.resourceId,
      ),
    );
    expect(freeSlotListSchema.parse(data.responses.empty?.value).items).toEqual(
      [],
    );

    expect(
      freeSlotListSchema.parse(data.responses.crossMidnight?.value).items,
    ).toEqual(expect.arrayContaining(any.items));

    const first = any.items[0];
    expect(Date.parse(first?.startAt ?? '')).toBe(
      Date.parse(data.now) + data.bookingLeadMinutes * 60_000,
    );
    expect(
      freeSlotSchema.safeParse({ ...first, bookingId: data.tenantId }).success,
    ).toBe(false);
    expect(
      freeSlotSchema.safeParse({ ...first, price: '7500.00' }).success,
    ).toBe(false);
    expect(
      freeSlotSchema.safeParse({
        ...first,
        startAt: '2026-12-14T13:30:00-03:00',
      }).success,
    ).toBe(false);
  });

  it('validates the documented problems through the shared RFC 9457 schema', () => {
    const expected = {
      validation: [400, 'validation', undefined],
      rangeTooLarge: [400, 'validation', 'range_too_large'],
      sessionRequired: [401, 'unauthorized', 'session_required'],
      missingPermission: [403, 'forbidden', 'missing_permission'],
      resourceUnavailable: [404, 'not_found', undefined],
      resourceBusy: [409, 'conflict', 'resource_busy'],
    };
    expect(Object.keys(data.problems).sort()).toEqual(
      Object.keys(expected).sort(),
    );
    for (const [name, tuple] of Object.entries(expected)) {
      const { status, code, reason } = problemSchema.parse(
        data.problems[name]?.value,
      );
      expect([status, code, reason], name).toEqual(tuple);
    }
  });
});
