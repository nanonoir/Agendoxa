import type { OperationContext } from '../../src/modules/agent/tools/index.js';

export const bookingId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1';
export const confirmationId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2';
export const lateAcceptanceId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa3';
const serviceId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa4';
const resourceId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa5';
export const operationId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa6';
export const slot = {
  serviceId,
  resource: { mode: 'SPECIFIC', resourceId },
  startAt: '2026-12-16T14:00:00Z',
} as const;
export const context: OperationContext = {
  customer: {
    tenantId: '11111111-1111-4111-8111-111111111111',
    requesterId: '22222222-2222-4222-8222-222222222222',
    connectionId: '33333333-3333-4333-8333-333333333333',
    conversationId: '44444444-4444-4444-8444-444444444444',
    sourceMessageIds: ['55555555-5555-4555-8555-555555555555'],
    controlRevision: 'rev-1',
  },
  requestId: '66666666-6666-4666-8666-666666666666',
  operationId,
};
export const scope = { kind: 'RESTRICTED', resourceIds: [resourceId] } as const;
export const prepared = {
  kind: 'ok',
  value: {
    confirmationId,
    summary: 'Review the change to your booking.',
    lateConsequence: {
      notice: 'The change is inside the notice window.',
      acceptanceId: lateAcceptanceId,
    },
  },
} as const;
export const cancelled = {
  kind: 'ok',
  value: { bookingId, status: 'CANCELLED', financialHandling: 'NONE' },
} as const;
export const rescheduled = {
  kind: 'ok',
  value: {
    booking: {
      id: bookingId,
      serviceName: 'Corte',
      resourceName: 'Martín',
      startAt: slot.startAt,
      endAt: '2026-12-16T14:30:00Z',
      status: 'CONFIRMED',
    },
    terms: {
      totalPrice: '5000.00',
      currency: 'ARS',
      requiredDeposit: '0.00',
      cancellationPolicy: '10 hours notice',
      reschedulePolicy: '10 hours notice',
    },
    supplementalDeposit: null,
  },
} as const;
