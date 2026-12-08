import { readFileSync } from 'node:fs';
import {
  applyRestrictionRequestSchema,
  createCustomerRequestSchema,
  customerDetailSchema,
  customerListQuerySchema,
  customerPageSchema,
  problemSchema,
  removeRestrictionRequestSchema,
  restrictionListSchema,
  restrictionSchema,
  updateCustomerRequestSchema,
} from '@agendoxa/shared';

const fixture = new URL(
  '../../../packages/shared/fixtures/customers.json',
  import.meta.url,
);

describe('CLI-01 customer contracts', () => {
  it('validates the CRM mock fixtures with the exported schemas', () => {
    const data: Record<string, unknown> = JSON.parse(
      readFileSync(fixture, 'utf8'),
    );
    const cases = {
      page: customerPageSchema,
      emptyPage: customerPageSchema,
      lastPage: customerPageSchema,
      customer: customerDetailSchema,
      blockedCustomer: customerDetailSchema,
      anonymousCustomer: customerDetailSchema,
      create: createCustomerRequestSchema,
      update: updateCustomerRequestSchema,
      applyRestriction: applyRestrictionRequestSchema,
      removeRestriction: removeRestrictionRequestSchema,
      restrictionHistory: restrictionListSchema,
      activeRestriction: restrictionSchema,
      removedRestriction: restrictionSchema,
    };

    for (const [key, schema] of Object.entries(cases)) {
      expect(schema.parse(data[key]), key).toEqual(data[key]);
    }

    const problems = data.problems as Record<string, unknown>;
    for (const [key, problem] of Object.entries(problems)) {
      expect(problemSchema.parse(problem), key).toEqual(problem);
    }
  });

  it('defaults the page limit to 25 when omitted', () => {
    expect(customerListQuerySchema.parse({})).toEqual({ limit: 25 });
  });

  it('decodes a digit string in the customer list query', () => {
    expect(
      customerListQuerySchema.parse({
        query: '+1202',
        limit: '25',
        cursor: 'next',
      }),
    ).toEqual({ query: '+1202', limit: 25, cursor: 'next' });
  });

  it.each(['0', '101', 'abc'])('rejects a page limit of %s', (limit) => {
    expect(customerListQuerySchema.safeParse({ limit }).success).toBe(false);
  });

  it('rejects invalid search and cursor lengths', () => {
    expect(customerListQuerySchema.safeParse({ query: 'a' }).success).toBe(
      false,
    );
    expect(customerListQuerySchema.safeParse({ cursor: '' }).success).toBe(
      false,
    );
    expect(
      customerListQuerySchema.safeParse({ cursor: 'x'.repeat(513) }).success,
    ).toBe(false);
  });

  it('accepts a nullable phone on create and only E.164 on phone updates', () => {
    expect(
      createCustomerRequestSchema.safeParse({ fullName: 'Test' }).success,
    ).toBe(true);
    expect(
      createCustomerRequestSchema.safeParse({ fullName: 'Test', phone: null })
        .success,
    ).toBe(true);
    expect(
      createCustomerRequestSchema.safeParse({
        fullName: 'Test',
        phone: '5550110',
      }).success,
    ).toBe(false);
    expect(updateCustomerRequestSchema.safeParse({ phone: null }).success).toBe(
      false,
    );
    expect(updateCustomerRequestSchema.safeParse({}).success).toBe(false);
    expect(
      updateCustomerRequestSchema.safeParse({
        fullName: 'Test',
        tenantId: 'foreign',
      }).success,
    ).toBe(false);
  });

  it('requires a reason and accepts only real restriction kinds', () => {
    expect(
      applyRestrictionRequestSchema.safeParse({ kind: 'NONE', reason: 'test' })
        .success,
    ).toBe(false);
    expect(
      applyRestrictionRequestSchema.safeParse({
        kind: 'FULL_PREPAYMENT',
        reason: 'test',
      }).success,
    ).toBe(true);
    expect(
      removeRestrictionRequestSchema.safeParse({ reason: '' }).success,
    ).toBe(false);
  });
});

describe('the shared Instant contract', () => {
  it.each([
    '2026-02-30T15:00:00Z',
    '2026-13-01T00:00:00Z',
    '2026-01-01T24:00:00Z',
    '2026-01-01T00:00:00.123456Z',
    '2026-01-01T00:00:00+00:00',
    '2026-01-01T00:00:00',
  ])('rejects %s in CustomerDetail', (createdAt) => {
    const data = JSON.parse(readFileSync(fixture, 'utf8'));
    expect(
      customerDetailSchema.safeParse({ ...data.customer, createdAt }).success,
    ).toBe(false);
  });

  it.each([
    '2028-02-29T00:00:00Z',
    '2028-02-29T00:00:00.1Z',
    '2028-02-29T00:00:00.12Z',
    '2028-02-29T00:00:00.123Z',
  ])('preserves %s in CustomerDetail', (createdAt) => {
    const data = JSON.parse(readFileSync(fixture, 'utf8'));
    expect(
      customerDetailSchema.parse({ ...data.customer, createdAt }).createdAt,
    ).toBe(createdAt);
  });
});
