export interface HoldOperationContext {
  readonly customer: {
    readonly tenantId: string;
    readonly requesterId: string;
    readonly connectionId: string;
    readonly conversationId: string;
    readonly sourceMessageIds: readonly string[];
    readonly controlRevision: string;
  };
  readonly requestId: string;
}

export interface HoldCommandContext extends HoldOperationContext {
  readonly batchId?: string;
  readonly scope:
    | { readonly kind: 'GENERAL' }
    | { readonly kind: 'RESTRICTED'; readonly resourceIds: readonly string[] };
}

export interface HoldOperationIdentity {
  readonly operationId: string;
  readonly inputFingerprint: string;
}

export interface CreateConversationalHoldInput {
  readonly slot: {
    readonly serviceId: string;
    readonly resource:
      | { readonly mode: 'ANY' }
      | { readonly mode: 'SPECIFIC'; readonly resourceId: string };
    readonly startAt: string;
  };
  readonly attendeeName?: string;
}

export interface AcquiredConversationalHold {
  readonly booking: {
    readonly id: string;
    readonly serviceName: string;
    readonly resourceName: string;
    readonly startAt: string;
    readonly endAt: string;
    readonly attendeeName?: string;
    readonly status: 'HOLD';
  };
  readonly terms: {
    readonly totalPrice: string;
    readonly currency: string;
    readonly requiredDeposit: string;
    readonly cancellationPolicy: string;
    readonly reschedulePolicy: string;
  };
  readonly holdExpiresAt: string;
  readonly confirmationId: string;
  readonly payment: { readonly kind: 'NOT_REQUIRED' };
}

export interface ConfirmConversationalHoldInput {
  readonly bookingId: string;
  readonly confirmationId: string;
}

export interface ConfirmedConversationalHold {
  readonly bookingId: string;
  readonly status: 'CONFIRMED';
}

export interface HoldRefusal {
  readonly code:
    | 'validation'
    | 'unauthorized'
    | 'forbidden'
    | 'not_found'
    | 'conflict'
    | 'rule_violation'
    | 'external_dependency'
    | 'internal';
  readonly reason?: string;
  readonly requestId: string;
}

export type HoldResult<T> =
  | { readonly kind: 'ok'; readonly value: T }
  | { readonly kind: 'refused'; readonly error: HoldRefusal };

export type HoldCommand = 'createHold' | 'confirmHoldWithoutDeposit';

type RecordedHoldResult = HoldResult<
  AcquiredConversationalHold | ConfirmedConversationalHold
>;

export type HoldOperationLookup =
  | { readonly kind: 'operation_id_conflict' }
  | { readonly kind: 'none' }
  | { readonly kind: 'uncertain'; readonly inputFingerprint: string }
  | { readonly kind: 'retention_expired' }
  | {
      readonly kind: 'recorded';
      readonly inputFingerprint: string;
      readonly result: RecordedHoldResult;
    };

export type HoldOperationReconciliation =
  | { readonly kind: 'resolved'; readonly result: RecordedHoldResult }
  | { readonly kind: 'unresolved' }
  | { readonly kind: 'retention_expired' };

/** Internal RES-05 workflow boundary. Authority and identity come from the backend. */
export interface ConversationalHoldFacade {
  createHold(
    context: HoldCommandContext,
    input: CreateConversationalHoldInput,
    identity: HoldOperationIdentity,
    signal?: AbortSignal,
  ): Promise<HoldResult<AcquiredConversationalHold>>;
  confirmHoldWithoutDeposit(
    context: HoldCommandContext,
    input: ConfirmConversationalHoldInput,
    identity: HoldOperationIdentity,
    signal?: AbortSignal,
  ): Promise<HoldResult<ConfirmedConversationalHold>>;
  lookup(
    context: HoldOperationContext,
    command: HoldCommand,
    operationId: string,
    signal?: AbortSignal,
  ): Promise<HoldOperationLookup>;
  reconcile(
    context: HoldOperationContext,
    command: HoldCommand,
    operationId: string,
    inputFingerprint: string,
    signal?: AbortSignal,
  ): Promise<HoldOperationReconciliation>;
}

/** Recoverable booking fact consumed by NOT-01 after confirmation commits. */
export interface HoldConfirmationFact {
  readonly version: '1.0';
  readonly tenantId: string;
  readonly operationId: string;
  readonly bookingId: string;
  readonly operation: 'CREATE';
  readonly confirmedAt: string;
}
