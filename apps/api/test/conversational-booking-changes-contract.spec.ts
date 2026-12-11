import { expectTypeOf } from 'vitest';
import {
  CentralizedCustomerToolExecutor,
  computeOperationFingerprint,
  type CustomerToolPorts,
} from '../src/modules/agent/tools/index.js';
import type {
  BookingChangeNoticeFact,
  ConversationalBookingChangesFacade,
  HoldAbandonedOutcome,
} from '../src/workflows/contracts/conversational-booking-changes.js';
import { FakeCustomerAuthorityResolver } from './doubles/agent-authority.double.js';
import {
  bookingId,
  cancelled,
  confirmationId,
  context,
  lateAcceptanceId,
  operationId,
  prepared,
  rescheduled,
  scope,
  slot,
} from './fixtures/conversational-booking-changes.fixtures.js';

function setup() {
  const facade = {
    prepareCustomerAction: vi
      .fn<ConversationalBookingChangesFacade['prepareCustomerAction']>()
      .mockResolvedValue(prepared),
    cancelOwnBooking: vi
      .fn<ConversationalBookingChangesFacade['cancelOwnBooking']>()
      .mockResolvedValue(cancelled),
    rescheduleOwnBooking: vi
      .fn<ConversationalBookingChangesFacade['rescheduleOwnBooking']>()
      .mockResolvedValue(rescheduled),
    lookup: vi
      .fn<ConversationalBookingChangesFacade['lookup']>()
      .mockResolvedValue({ kind: 'none' }),
    reconcile: vi
      .fn<ConversationalBookingChangesFacade['reconcile']>()
      .mockResolvedValue({ kind: 'unresolved' }),
  } satisfies ConversationalBookingChangesFacade;

  // I10 routes the other action and mutation names to the HOLD facade.
  const ports: CustomerToolPorts = {
    actionPreparation: {
      prepareCustomerAction: (trusted, input, signal) =>
        input.action.kind === 'CONFIRM_HOLD'
          ? Promise.resolve({
              kind: 'refused',
              error: {
                code: 'external_dependency',
                requestId: trusted.requestId,
              },
            })
          : facade.prepareCustomerAction(
              trusted,
              { action: input.action },
              signal,
            ),
    },
    bookingMutations: facade,
    operationRecovery: {
      lookup: (trusted, tool, id, signal) =>
        tool === 'cancelOwnBooking' || tool === 'rescheduleOwnBooking'
          ? facade.lookup(trusted, tool, id, signal)
          : Promise.resolve({ kind: 'none' }),
      reconcile: (trusted, tool, id, fingerprint, signal) =>
        tool === 'cancelOwnBooking' || tool === 'rescheduleOwnBooking'
          ? facade.reconcile(trusted, tool, id, fingerprint, signal)
          : Promise.resolve({ kind: 'unresolved' }),
    },
  };
  const authority = new FakeCustomerAuthorityResolver([
    {
      tenantId: context.customer.tenantId,
      connectionId: context.customer.connectionId,
      scope,
      activeRequesters: [context.customer.requesterId],
      currentControlRevision: context.customer.controlRevision,
    },
  ]);
  return {
    facade,
    executor: new CentralizedCustomerToolExecutor({ authority, ports }),
  };
}

describe('RES-04a I10 workflow contract', () => {
  it.each([
    { kind: 'CANCEL', bookingId },
    { kind: 'RESCHEDULE', bookingId, slot },
  ] as const)(
    'forwards $kind preparation and both confirmation references',
    async (action) => {
      const { facade, executor } = setup();
      await expect(
        executor.execute('prepareCustomerAction', { action }, context),
      ).resolves.toEqual(prepared);
      expect(facade.prepareCustomerAction).toHaveBeenCalledWith(
        expect.objectContaining({ customer: context.customer, scope }),
        { action },
        undefined,
      );
      expect(facade.cancelOwnBooking).not.toHaveBeenCalled();
      expect(facade.rescheduleOwnBooking).not.toHaveBeenCalled();
    },
  );

  it('passes acceptance, trusted context and stable operation identity to cancellation', async () => {
    const { facade, executor } = setup();
    const input = { bookingId, confirmationId, lateAcceptanceId };
    const fingerprint = computeOperationFingerprint(
      context.customer,
      'cancelOwnBooking',
      input,
    );

    await expect(
      executor.execute('cancelOwnBooking', input, context),
    ).resolves.toEqual(cancelled);
    expect(facade.cancelOwnBooking).toHaveBeenCalledWith(
      expect.objectContaining({ customer: context.customer, scope }),
      input,
      { operationId, inputFingerprint: fingerprint },
      undefined,
    );
    facade.lookup.mockResolvedValue({
      kind: 'recorded',
      inputFingerprint: fingerprint,
      result: cancelled,
    });
    await expect(
      executor.execute('cancelOwnBooking', input, context),
    ).resolves.toEqual(cancelled);
    expect(facade.cancelOwnBooking).toHaveBeenCalledTimes(1);
  });

  it('preserves the destination and forwards a refused move without a success payload', async () => {
    const { facade, executor } = setup();
    const input = { bookingId, slot, confirmationId, lateAcceptanceId };
    const occupied = {
      kind: 'refused',
      error: {
        code: 'conflict',
        reason: 'slot_unavailable',
        requestId: context.requestId,
      },
    } as const;
    facade.rescheduleOwnBooking.mockResolvedValueOnce(occupied);
    await expect(
      executor.execute('rescheduleOwnBooking', input, context),
    ).resolves.toEqual(occupied);
    expect(facade.rescheduleOwnBooking).toHaveBeenCalledWith(
      expect.objectContaining({ customer: context.customer, scope }),
      input,
      {
        operationId,
        inputFingerprint: computeOperationFingerprint(
          context.customer,
          'rescheduleOwnBooking',
          input,
        ),
      },
      undefined,
    );
  });

  it('recovers an uncertain reschedule with the same operation ID and fingerprint', async () => {
    const { facade, executor } = setup();
    const input = { bookingId, slot, confirmationId, lateAcceptanceId };
    const fingerprint = computeOperationFingerprint(
      context.customer,
      'rescheduleOwnBooking',
      input,
    );
    facade.lookup.mockResolvedValue({
      kind: 'uncertain',
      inputFingerprint: fingerprint,
    });
    facade.reconcile.mockResolvedValue({
      kind: 'resolved',
      result: rescheduled,
    });
    await expect(
      executor.execute('rescheduleOwnBooking', input, context),
    ).resolves.toEqual(rescheduled);
    expect(facade.reconcile).toHaveBeenCalledWith(
      context,
      'rescheduleOwnBooking',
      operationId,
      fingerprint,
      undefined,
    );
    expect(facade.rescheduleOwnBooking).not.toHaveBeenCalled();
  });

  it('matches the NOT-01 v1.0 notice and HOLD withdrawal contracts', () => {
    expectTypeOf<BookingChangeNoticeFact>().toEqualTypeOf<{
      readonly version: '1.0';
      readonly tenantId: string;
      readonly operationId: string;
      readonly bookingId: string;
      readonly operation: 'CANCEL' | 'RESCHEDULE';
      readonly confirmedAt: string;
    }>();
    expectTypeOf<HoldAbandonedOutcome>().toEqualTypeOf<{
      readonly kind: 'hold_abandoned';
      readonly tenantId: string;
      readonly operationId: string;
      readonly bookingId: string;
    }>();
  });
});
