export interface BookingChangeOperationContext {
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

interface BookingChangeContext extends BookingChangeOperationContext {
  readonly scope:
    | { readonly kind: 'GENERAL' }
    | { readonly kind: 'RESTRICTED'; readonly resourceIds: readonly string[] };
}

export interface BookingChangeIdentity {
  readonly operationId: string;
  readonly inputFingerprint: string;
}

interface SlotSelection {
  readonly serviceId: string;
  readonly resource:
    | { readonly mode: 'ANY' }
    | { readonly mode: 'SPECIFIC'; readonly resourceId: string };
  readonly startAt: string;
}

type BookingChangeAction =
  | { readonly kind: 'CANCEL'; readonly bookingId: string }
  | {
      readonly kind: 'RESCHEDULE';
      readonly bookingId: string;
      readonly slot: SlotSelection;
    };

interface PreparedBookingChange {
  readonly confirmationId: string;
  readonly summary: string;
  readonly lateConsequence?: {
    readonly notice: string;
    readonly acceptanceId: string;
  };
}

interface ConfirmedBookingChangeInput {
  readonly bookingId: string;
  readonly confirmationId: string;
  readonly lateAcceptanceId?: string;
}

interface CancelledBooking {
  readonly bookingId: string;
  readonly status: 'CANCELLED';
  readonly financialHandling: 'NONE' | 'PERSONNEL_REQUIRED';
}

interface RescheduledBooking {
  readonly booking: {
    readonly id: string;
    readonly serviceName: string;
    readonly resourceName: string;
    readonly startAt: string;
    readonly endAt: string;
    readonly attendeeName?: string;
    readonly status: 'CONFIRMED';
  };
  readonly terms: {
    readonly totalPrice: string;
    readonly currency: string;
    readonly requiredDeposit: string;
    readonly cancellationPolicy: string;
    readonly reschedulePolicy: string;
  };
  readonly supplementalDeposit: null;
}

export interface BookingChangeRefusal {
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

export type BookingChangeResult<T> =
  | { readonly kind: 'ok'; readonly value: T }
  | { readonly kind: 'refused'; readonly error: BookingChangeRefusal };

type RecordedBookingChange = BookingChangeResult<
  CancelledBooking | RescheduledBooking
>;
type BookingChangeCommand = 'cancelOwnBooking' | 'rescheduleOwnBooking';

type BookingChangeLookup =
  | { readonly kind: 'none' }
  | {
      readonly kind: 'recorded';
      readonly inputFingerprint: string;
      readonly result: RecordedBookingChange;
    }
  | { readonly kind: 'uncertain'; readonly inputFingerprint: string }
  | { readonly kind: 'retention_expired' };

type BookingChangeReconciliation =
  | { readonly kind: 'resolved'; readonly result: RecordedBookingChange }
  | { readonly kind: 'unresolved' }
  | { readonly kind: 'retention_expired' };

/** Authority and admission identity are supplied by the backend. */
export interface ConversationalBookingChangesFacade {
  prepareCustomerAction(
    context: BookingChangeContext,
    input: { readonly action: BookingChangeAction },
    signal?: AbortSignal,
  ): Promise<BookingChangeResult<PreparedBookingChange>>;
  cancelOwnBooking(
    context: BookingChangeContext,
    input: ConfirmedBookingChangeInput,
    identity: BookingChangeIdentity,
    signal?: AbortSignal,
  ): Promise<BookingChangeResult<CancelledBooking>>;
  rescheduleOwnBooking(
    context: BookingChangeContext,
    input: ConfirmedBookingChangeInput & { readonly slot: SlotSelection },
    identity: BookingChangeIdentity,
    signal?: AbortSignal,
  ): Promise<BookingChangeResult<RescheduledBooking>>;
  lookup(
    context: BookingChangeOperationContext,
    command: BookingChangeCommand,
    operationId: string,
    signal?: AbortSignal,
  ): Promise<BookingChangeLookup>;
  reconcile(
    context: BookingChangeOperationContext,
    command: BookingChangeCommand,
    operationId: string,
    inputFingerprint: string,
    signal?: AbortSignal,
  ): Promise<BookingChangeReconciliation>;
}

/** Replace with NOT-01's InternalOperationNotice when #208 lands. */
export interface BookingChangeNoticeFact {
  readonly version: '1.0';
  readonly tenantId: string;
  readonly operationId: string;
  readonly bookingId: string;
  readonly operation: 'CANCEL' | 'RESCHEDULE';
  readonly confirmedAt: string;
}

/** Existing NOT-01 lifecycle input for a committed withdrawal. */
export interface HoldAbandonedOutcome {
  readonly kind: 'hold_abandoned';
  readonly tenantId: string;
  readonly operationId: string;
  readonly bookingId: string;
}
