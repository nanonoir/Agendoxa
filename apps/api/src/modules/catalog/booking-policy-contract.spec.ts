import { readFileSync } from 'node:fs';
import {
  bookingPolicyListSchema,
  bookingPolicySchema,
  depositRuleSchema,
  effectiveBookingPolicyQuerySchema,
  effectiveBookingPolicySchema,
  overridePolicyFieldsSchema,
  problemSchema,
  resourceAssignmentSchema,
  tenantPolicyFieldsSchema,
} from '@agendoxa/shared';

const examples: Record<string, unknown> = JSON.parse(
  readFileSync(
    new URL(
      '../../../../../packages/shared/fixtures/booking-policies.examples.json',
      import.meta.url,
    ),
    'utf8',
  ),
);

describe('CAT-03 booking policy contracts', () => {
  it('accepts stored scopes, full replacement fields and an empty list', () => {
    const list = bookingPolicyListSchema.parse(examples.policyList);
    expect(list).toEqual(examples.policyList);
    expect(list.items.map(({ scope }) => scope)).toEqual([
      'TENANT',
      'SERVICE',
      'RESOURCE',
    ]);
    for (const { scope, fields } of list.items) {
      const replacement =
        scope === 'TENANT'
          ? tenantPolicyFieldsSchema
          : overridePolicyFieldsSchema;
      expect(replacement.parse(fields)).toEqual(fields);
    }
    expect(bookingPolicyListSchema.parse(examples.emptyPolicyList)).toEqual({
      items: [],
    });
  });

  it.each([
    'effectivePolicyMixed',
    'effectivePolicyDisabled',
    'effectivePolicyDefaults',
    'effectivePolicyPercentage',
  ])('accepts the resolved values and sources in %s', (name) => {
    expect(effectiveBookingPolicySchema.parse(examples[name])).toEqual(
      examples[name],
    );
  });

  it('requires both effective query identifiers', () => {
    const query = effectiveBookingPolicyQuerySchema.parse(
      examples.effectiveQuery,
    );
    expect(query).toEqual(examples.effectiveQuery);
    for (const invalid of [
      { serviceId: query.serviceId },
      { ...query, resourceId: 'not-a-uuid' },
      { ...query, resourceId: [query.resourceId, query.resourceId] },
    ]) {
      expect(effectiveBookingPolicyQuerySchema.safeParse(invalid).success).toBe(
        false,
      );
    }
  });

  it.each([
    { mode: 'DISABLED', value: null },
    { mode: 'FIXED', value: '0.01' },
    { mode: 'FIXED', value: '9999999999.99' },
    { mode: 'PERCENTAGE', value: '0.01' },
    { mode: 'PERCENTAGE', value: '100.00' },
  ])('accepts the deposit variant %o', (deposit) => {
    expect(depositRuleSchema.parse(deposit)).toEqual(deposit);
  });

  it.each([
    { mode: 'DISABLED' },
    { mode: 'DISABLED', value: '0.00' },
    { mode: 'FIXED', value: '0.00' },
    { mode: 'FIXED', value: '10000000000.00' },
    { mode: 'FIXED', value: 15 },
    { mode: 'FIXED', value: null },
    { mode: 'PERCENTAGE', value: '0.00' },
    { mode: 'PERCENTAGE', value: '100.01' },
    { mode: 'PERCENTAGE', value: '10.001' },
    { mode: 'PERCENTAGE', value: '10.00', currency: 'ARS' },
  ])('rejects the malformed deposit variant %o', (deposit) => {
    expect(depositRuleSchema.safeParse(deposit).success).toBe(false);
  });

  it('requires complete replacement fields and enforces their scope and bounds', () => {
    const { items } = bookingPolicyListSchema.parse(examples.policyList);
    const tenant = items.find((policy) => policy.scope === 'TENANT')!;
    const service = items.find((policy) => policy.scope === 'SERVICE')!;
    expect(
      overridePolicyFieldsSchema.safeParse({
        ...service.fields,
        noticeMinutes: 0,
        rescheduleLimit: 2147483647,
      }).success,
    ).toBe(true);
    for (const fields of [
      { ...service.fields, futureBookingLimit: null },
      { ...service.fields, bookingLeadMinutes: null },
      { ...service.fields, reminderLeadMinutes: -1 },
      { ...service.fields, noticeMinutes: 1.5 },
      { ...service.fields, rescheduleLimit: 2147483648 },
      { ...service.fields, deposit: undefined },
    ]) {
      expect(overridePolicyFieldsSchema.safeParse(fields).success).toBe(false);
    }
    for (const fields of [
      { ...tenant.fields, futureBookingLimit: 0 },
      { ...tenant.fields, bookingLeadMinutes: undefined },
    ]) {
      expect(tenantPolicyFieldsSchema.safeParse(fields).success).toBe(false);
    }
    for (const policy of [
      { ...tenant, serviceId: service.serviceId },
      { ...service, serviceId: null },
      { ...service, fields: tenant.fields },
      { ...tenant, fields: service.fields },
    ]) {
      expect(bookingPolicySchema.safeParse(policy).success).toBe(false);
    }
  });

  it('requires concrete lead time, a resolved deposit and tenant-only sources', () => {
    const policy = effectiveBookingPolicySchema.parse(
      examples.effectivePolicyMixed,
    );
    for (const input of [
      { ...policy, bookingLeadMinutes: null },
      { ...policy, deposit: null },
      {
        ...policy,
        sources: { ...policy.sources, futureBookingLimit: 'RESOURCE' },
      },
      { ...policy, sources: { ...policy.sources, noticeMinutes: undefined } },
    ]) {
      expect(effectiveBookingPolicySchema.safeParse(input).success).toBe(false);
    }
  });

  it('accepts both assignment modes and refuses client-supplied cursor fields', () => {
    for (const name of ['assignmentPreference', 'assignmentRotation']) {
      expect(resourceAssignmentSchema.parse(examples[name])).toEqual(
        examples[name],
      );
    }
    expect(resourceAssignmentSchema.safeParse({ mode: 'RANDOM' }).success).toBe(
      false,
    );
    expect(
      resourceAssignmentSchema.safeParse({
        mode: 'ROTATION',
        cursorResourceId: null,
      }).success,
    ).toBe(false);
  });

  it.each(['missingPermission', 'missingSession', 'targetNotFound'])(
    'matches the shared Problem contract for %s',
    (name) => {
      expect(problemSchema.parse(examples[name])).toEqual(examples[name]);
    },
  );
});
