import { describe, expect, it } from 'vitest';
import {
  resolveBookingPolicy,
  type BookingPolicyDeposit,
  type BookingPolicyLayers,
  type BookingPolicyOverride,
} from './resolve-booking-policy.js';

const inherit = {
  noticeMinutes: null,
  reminderLeadMinutes: null,
  deposit: null,
  depositRefundPolicy: null,
  rescheduleLimit: null,
} satisfies BookingPolicyOverride;

describe('resolveBookingPolicy', () => {
  it.each([
    { label: 'missing rows', layers: {} },
    {
      label: 'all-null rows',
      layers: {
        tenant: {
          ...inherit,
          bookingLeadMinutes: null,
          futureBookingLimit: null,
        },
        service: inherit,
        resource: inherit,
      },
    },
  ] satisfies { label: string; layers: BookingPolicyLayers }[])(
    'uses all defaults with $label',
    ({ layers }) => {
      expect(resolveBookingPolicy(layers)).toEqual({
        noticeMinutes: 600,
        bookingLeadMinutes: 0,
        reminderLeadMinutes: null,
        deposit: { mode: 'DISABLED', value: null },
        depositRefundPolicy: null,
        rescheduleLimit: null,
        futureBookingLimit: null,
        sources: {
          noticeMinutes: 'DEFAULT',
          bookingLeadMinutes: 'DEFAULT',
          reminderLeadMinutes: 'DEFAULT',
          deposit: 'DEFAULT',
          depositRefundPolicy: 'DEFAULT',
          rescheduleLimit: 'DEFAULT',
          futureBookingLimit: 'DEFAULT',
        },
      });
    },
  );

  it('resolves each field separately and treats zero as configured', () => {
    expect(
      resolveBookingPolicy({
        tenant: {
          ...inherit,
          noticeMinutes: 240,
          bookingLeadMinutes: 0,
          futureBookingLimit: 4,
          depositRefundPolicy: 'REFUND_POSSIBLE',
        },
        service: {
          ...inherit,
          noticeMinutes: 90,
          deposit: { mode: 'FIXED', value: '125.00' },
          rescheduleLimit: 2,
        },
        resource: { ...inherit, noticeMinutes: 0, rescheduleLimit: 0 },
      }),
    ).toEqual({
      noticeMinutes: 0,
      bookingLeadMinutes: 0,
      reminderLeadMinutes: null,
      deposit: { mode: 'FIXED', value: '125.00' },
      depositRefundPolicy: 'REFUND_POSSIBLE',
      rescheduleLimit: 0,
      futureBookingLimit: 4,
      sources: {
        noticeMinutes: 'RESOURCE',
        bookingLeadMinutes: 'TENANT',
        reminderLeadMinutes: 'DEFAULT',
        deposit: 'SERVICE',
        depositRefundPolicy: 'TENANT',
        rescheduleLimit: 'RESOURCE',
        futureBookingLimit: 'TENANT',
      },
    });
  });

  it('lets a resource disable an inherited deposit while leaving refund resolution independent', () => {
    expect(
      resolveBookingPolicy({
        service: {
          ...inherit,
          deposit: { mode: 'PERCENTAGE', value: '100.00' },
          depositRefundPolicy: 'NO_MONEY_BACK',
        },
        resource: { ...inherit, deposit: { mode: 'DISABLED', value: null } },
      }),
    ).toMatchObject({
      deposit: { mode: 'DISABLED', value: null },
      depositRefundPolicy: 'NO_MONEY_BACK',
      sources: { deposit: 'RESOURCE', depositRefundPolicy: 'SERVICE' },
    });
  });

  it.each([
    { mode: 'FIXED', value: '0.01' },
    { mode: 'FIXED', value: '9999999999.99' },
    { mode: 'PERCENTAGE', value: '0.01' },
    { mode: 'PERCENTAGE', value: '100.00' },
  ] satisfies BookingPolicyDeposit[])(
    'preserves exact $mode boundary $value when an override inherits it',
    (deposit) => {
      expect(
        resolveBookingPolicy({
          tenant: {
            ...inherit,
            deposit,
            bookingLeadMinutes: 30,
            futureBookingLimit: null,
          },
          service: inherit,
        }),
      ).toMatchObject({
        deposit,
        bookingLeadMinutes: 30,
        sources: { deposit: 'TENANT', bookingLeadMinutes: 'TENANT' },
      });
    },
  );
});
