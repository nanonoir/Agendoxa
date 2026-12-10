import type {
  AcquiredConversationalHold,
  ConversationalHoldFacade,
  HoldCommand,
  HoldConfirmationFact,
  HoldOperationContext,
  HoldOperationLookup,
  HoldOperationReconciliation,
  HoldRefusal,
} from '../../src/workflows/contracts/conversational-hold.js';

type RecoveryFixture = {
  readonly lookup: HoldOperationLookup;
  readonly reconciliation?: HoldOperationReconciliation;
};

export class ConversationalHoldDouble implements ConversationalHoldFacade {
  private readonly operations = new Map<string, RecoveryFixture>();
  readonly confirmationFacts: HoldConfirmationFact[] = [];

  constructor(
    private readonly hold: AcquiredConversationalHold,
    private readonly confirmation:
      { readonly confirmedAt: string } | Omit<HoldRefusal, 'requestId'>,
  ) {}

  seedRecovery(
    context: HoldOperationContext,
    command: HoldCommand,
    operationId: string,
    fixture: RecoveryFixture,
  ): void {
    this.operations.set(this.key(context, command, operationId), fixture);
  }

  readonly createHold: ConversationalHoldFacade['createHold'] = (
    context,
    _input,
    { operationId, inputFingerprint },
  ) => {
    const result = { kind: 'ok', value: this.hold } as const;
    this.seedRecovery(context, 'createHold', operationId, {
      lookup: { kind: 'recorded', inputFingerprint, result },
    });
    return Promise.resolve(result);
  };

  readonly confirmHoldWithoutDeposit: ConversationalHoldFacade['confirmHoldWithoutDeposit'] =
    (context, { bookingId }, { operationId, inputFingerprint }) => {
      const result =
        'confirmedAt' in this.confirmation
          ? ({ kind: 'ok', value: { bookingId, status: 'CONFIRMED' } } as const)
          : ({
              kind: 'refused',
              error: { ...this.confirmation, requestId: context.requestId },
            } as const);
      this.seedRecovery(context, 'confirmHoldWithoutDeposit', operationId, {
        lookup: { kind: 'recorded', inputFingerprint, result },
      });
      if ('confirmedAt' in this.confirmation) {
        this.confirmationFacts.push({
          version: '1.0',
          tenantId: context.customer.tenantId,
          operationId,
          bookingId,
          operation: 'CREATE',
          confirmedAt: this.confirmation.confirmedAt,
        });
      }
      return Promise.resolve(result);
    };

  readonly lookup: ConversationalHoldFacade['lookup'] = (
    context,
    command,
    operationId,
  ) =>
    Promise.resolve(
      this.operations.get(this.key(context, command, operationId))?.lookup ?? {
        kind: 'none',
      },
    );

  readonly reconcile: ConversationalHoldFacade['reconcile'] = (
    context,
    command,
    operationId,
    inputFingerprint,
  ) => {
    const fixture = this.operations.get(
      this.key(context, command, operationId),
    );
    if (fixture?.lookup.kind === 'retention_expired') {
      return Promise.resolve({ kind: 'retention_expired' });
    }
    if (
      fixture?.lookup.kind === 'uncertain' &&
      fixture.lookup.inputFingerprint === inputFingerprint
    ) {
      return Promise.resolve(fixture.reconciliation ?? { kind: 'unresolved' });
    }
    return Promise.resolve({ kind: 'unresolved' });
  };

  private key(
    { customer }: HoldOperationContext,
    command: HoldCommand,
    operationId: string,
  ): string {
    return JSON.stringify([
      customer.tenantId,
      customer.requesterId,
      command,
      operationId,
    ]);
  }
}
