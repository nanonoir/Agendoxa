import {
  CentralizedCustomerToolExecutor,
  computeOperationFingerprint,
  type AcquiredHold,
  type BookingMutationsPort,
  type ConfirmHoldWithoutDepositInput,
  type ConfirmHoldWithoutDepositOutput,
  type OperationAdmissionIdentity,
  type OperationContext,
  type OperationRecoveryPort,
  type ToolResult,
} from '../src/modules/agent/tools/index.js';
import type {
  ConversationalHoldFacade,
  HoldConfirmationFact,
  HoldCommand,
} from '../src/workflows/contracts/conversational-hold.js';
import { FakeCustomerAuthorityResolver } from './doubles/agent-authority.double.js';
import { ConversationalHoldDouble } from './doubles/conversational-hold.double.js';

const id = (suffix: number) =>
  `00000000-0000-4000-8000-${String(suffix).padStart(12, '0')}`;

const context = {
  customer: {
    tenantId: id(1),
    requesterId: id(2),
    connectionId: id(3),
    conversationId: id(4),
    sourceMessageIds: [id(5)],
    controlRevision: 'rev-1',
  },
  requestId: id(6),
  operationId: id(7),
} satisfies OperationContext;

const createInput = {
  slot: {
    serviceId: id(8),
    resource: { mode: 'ANY' },
    startAt: '2026-12-10T13:30:00Z',
  },
} as const;

const hold = {
  booking: {
    id: id(9),
    serviceName: 'Corte',
    resourceName: 'Recurso A',
    startAt: createInput.slot.startAt,
    endAt: '2026-12-10T14:00:00Z',
    status: 'HOLD',
  },
  terms: {
    totalPrice: '8000.00',
    currency: 'ARS',
    requiredDeposit: '0.00',
    cancellationPolicy: 'Política de cancelación',
    reschedulePolicy: 'Política de reprogramación',
  },
  holdExpiresAt: '2026-12-10T13:10:00Z',
  confirmationId: id(10),
  payment: { kind: 'NOT_REQUIRED' },
} as const satisfies AcquiredHold;

const confirmationContext = { ...context, operationId: id(11) };
const confirmInput = {
  bookingId: hold.booking.id,
  confirmationId: hold.confirmationId,
} satisfies ConfirmHoldWithoutDepositInput;
const confirmed = {
  kind: 'ok',
  value: { bookingId: confirmInput.bookingId, status: 'CONFIRMED' },
} as const satisfies ToolResult<ConfirmHoldWithoutDepositOutput>;
const confirmedAt = '2026-12-10T13:05:00Z';

function isHoldCommand(command: string): command is HoldCommand {
  return command === 'createHold' || command === 'confirmHoldWithoutDeposit';
}

function setup(
  confirmation: ConstructorParameters<typeof ConversationalHoldDouble>[1] = {
    confirmedAt,
  },
) {
  const double = new ConversationalHoldDouble(hold, confirmation);
  const facade: ConversationalHoldFacade = double;
  const bookingMutations: BookingMutationsPort = facade;
  const operationRecovery: OperationRecoveryPort = {
    lookup: async (ctx, tool, operationId, signal) => {
      if (!isHoldCommand(tool)) return { kind: 'none' };
      const observed = await facade.lookup(ctx, tool, operationId, signal);
      if (observed.kind === 'operation_id_conflict')
        return { kind: 'retention_expired' };
      return observed;
    },
    reconcile: (ctx, tool, operationId, fingerprint, signal) =>
      isHoldCommand(tool)
        ? facade.reconcile(ctx, tool, operationId, fingerprint, signal)
        : Promise.resolve({ kind: 'unresolved' }),
  };
  const authority = new FakeCustomerAuthorityResolver([
    {
      tenantId: context.customer.tenantId,
      connectionId: context.customer.connectionId,
      activeRequesters: [context.customer.requesterId],
      scope: { kind: 'RESTRICTED', resourceIds: [id(12)] },
    },
  ]);
  return {
    double,
    authority,
    executor: new CentralizedCustomerToolExecutor({
      authority,
      ports: { bookingMutations, operationRecovery },
    }),
  };
}

describe('RES-05 workflow contract through AGT-02', () => {
  it('passes both commands through and publishes only the confirmation fact', async () => {
    const { executor, double } = setup();
    const create = vi.spyOn(double, 'createHold');
    const confirm = vi.spyOn(double, 'confirmHoldWithoutDeposit');
    await expect(
      executor.execute('createHold', createInput, context),
    ).resolves.toEqual({
      kind: 'ok',
      value: hold,
    });
    expect(create.mock.calls[0]?.[0]).toMatchObject({
      customer: context.customer,
      scope: { kind: 'RESTRICTED', resourceIds: [id(12)] },
    });
    expect(create.mock.calls[0]?.[2]).toEqual({
      operationId: context.operationId,
      inputFingerprint: computeOperationFingerprint(
        context.customer,
        'createHold',
        createInput,
      ),
    } satisfies OperationAdmissionIdentity);
    expect(double.confirmationFacts).toEqual([]);

    await expect(
      executor.execute(
        'confirmHoldWithoutDeposit',
        confirmInput,
        confirmationContext,
      ),
    ).resolves.toEqual(confirmed);
    await expect(
      executor.execute(
        'confirmHoldWithoutDeposit',
        confirmInput,
        confirmationContext,
      ),
    ).resolves.toEqual(confirmed);
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(double.confirmationFacts).toEqual([
      {
        version: '1.0',
        tenantId: context.customer.tenantId,
        operationId: confirmationContext.operationId,
        bookingId: hold.booking.id,
        operation: 'CREATE',
        confirmedAt,
      } satisfies HoldConfirmationFact,
    ]);
  });

  it.each([
    ['missing or mismatched proof', 'conflict', 'confirmation_invalid'],
    ['expired proof', 'conflict', 'confirmation_expired'],
    ['appointment start or HOLD deadline reached', 'conflict', 'state_changed'],
    [
      'current policy or restriction requires payment',
      'rule_violation',
      'deposit_required',
    ],
    [
      'current requester is blocked',
      'rule_violation',
      'requester_not_eligible',
    ],
    ['foreign booking or revoked resource scope', 'not_found', undefined],
  ] as const)(
    'preserves the refusal for %s',
    async (_scenario, code, reason) => {
      const { executor, double } = setup({
        code,
        ...(reason ? { reason } : {}),
      });
      await expect(
        executor.execute(
          'confirmHoldWithoutDeposit',
          confirmInput,
          confirmationContext,
        ),
      ).resolves.toEqual({
        kind: 'refused',
        error: {
          code,
          ...(reason ? { reason } : {}),
          requestId: context.requestId,
        },
      });
      expect(double.confirmationFacts).toEqual([]);
    },
  );

  it('recovers the result after a lost response during takeover using the same identity', async () => {
    const { executor, double, authority } = setup();
    const confirm = vi.spyOn(double, 'confirmHoldWithoutDeposit');
    const fingerprint = computeOperationFingerprint(
      context.customer,
      'confirmHoldWithoutDeposit',
      confirmInput,
    );
    double.seedRecovery(
      confirmationContext,
      'confirmHoldWithoutDeposit',
      confirmationContext.operationId,
      {
        lookup: { kind: 'uncertain', inputFingerprint: fingerprint },
        reconciliation: { kind: 'resolved', result: confirmed },
      },
    );
    authority.patchConnection(
      context.customer.tenantId,
      context.customer.connectionId,
      { takeoverActive: true },
    );

    await expect(
      executor.execute(
        'confirmHoldWithoutDeposit',
        confirmInput,
        confirmationContext,
      ),
    ).resolves.toEqual(confirmed);
    expect(confirm).not.toHaveBeenCalled();
  });

  it('rejects a fresh confirmation during takeover', async () => {
    const { executor, double, authority } = setup();
    const confirm = vi.spyOn(double, 'confirmHoldWithoutDeposit');
    authority.patchConnection(
      context.customer.tenantId,
      context.customer.connectionId,
      { takeoverActive: true },
    );

    await expect(
      executor.execute(
        'confirmHoldWithoutDeposit',
        confirmInput,
        confirmationContext,
      ),
    ).resolves.toMatchObject({
      kind: 'refused',
      error: { code: 'conflict', reason: 'takeover_active' },
    });
    expect(confirm).not.toHaveBeenCalled();
  });

  it.each([
    'unresolved',
    'retention_expired',
    'different_fingerprint',
  ] as const)('prevents blind execution for %s', async (scenario) => {
    const { executor, double } = setup();
    const confirm = vi.spyOn(double, 'confirmHoldWithoutDeposit');
    const fingerprint = computeOperationFingerprint(
      context.customer,
      'confirmHoldWithoutDeposit',
      confirmInput,
    );
    double.seedRecovery(
      confirmationContext,
      'confirmHoldWithoutDeposit',
      confirmationContext.operationId,
      {
        lookup:
          scenario === 'retention_expired'
            ? { kind: 'retention_expired' }
            : {
                kind: 'uncertain',
                inputFingerprint:
                  scenario === 'different_fingerprint'
                    ? 'different'
                    : fingerprint,
              },
        reconciliation: { kind: 'unresolved' },
      },
    );

    await expect(
      executor.execute(
        'confirmHoldWithoutDeposit',
        confirmInput,
        confirmationContext,
      ),
    ).resolves.toMatchObject({
      kind: 'refused',
      error: {
        code: 'conflict',
        reason:
          scenario === 'different_fingerprint'
            ? 'operation_id_conflict'
            : 'reconciliation_required',
      },
    });
    expect(confirm).not.toHaveBeenCalled();
  });
});
