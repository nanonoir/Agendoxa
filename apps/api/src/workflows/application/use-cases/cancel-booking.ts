import type { CancelBookingRequest, LateChangeNotice } from '@agendoxa/shared';
import type {
  BookingCancellation,
  CancellationTarget,
} from '../../../modules/bookings/contracts/booking-cancellation.js';
import type {
  PermissionChecker,
  TenantContext,
} from '../../../platform/context/tenant-context.js';
import type {
  TransactionRunner,
  TransactionScope,
} from '../../../platform/transactions/transaction-runner.js';
import type {
  BookingChangeNoticeFact,
  ConversationalBookingChangesFacade,
  HoldAbandonedOutcome,
} from '../../contracts/conversational-booking-changes.js';

type OwnCommand = Parameters<
  ConversationalBookingChangesFacade['cancelOwnBooking']
>;
type OwnContext = OwnCommand[0];
type OwnInput = OwnCommand[1];
type OperationIdentity = OwnCommand[2];
type OwnResult = Awaited<
  ReturnType<ConversationalBookingChangesFacade['cancelOwnBooking']>
>;
type CancelledBooking = Extract<OwnResult, { kind: 'ok' }>['value'];

export class CancellationRefused extends Error {
  constructor(
    readonly code:
      'not_found' | 'conflict' | 'rule_violation' | 'forbidden' | 'validation',
    readonly reason?: string,
    readonly lateChange?: LateChangeNotice,
  ) {
    super(reason ?? code);
  }
}

export interface CancellationSuccess {
  readonly result: CancelledBooking;
  readonly notice: BookingChangeNoticeFact | HoldAbandonedOutcome | null;
}

type RecordedCancellation = {
  readonly result: OwnResult;
  readonly notice: CancellationSuccess['notice'];
};

type RecordedCancellationObservation = {
  kind: 'recorded';
  inputFingerprint: string;
  outcome: RecordedCancellation;
};

type CancellationObservation =
  RecordedCancellationObservation | { kind: 'uncertain' | 'retention_expired' };

function recoverCancellation(
  previous: CancellationObservation,
  context: OwnContext,
  identity: OperationIdentity,
): RecordedCancellation {
  if (
    previous.kind === 'recorded' &&
    previous.inputFingerprint === identity.inputFingerprint
  ) {
    return previous.outcome;
  }
  return {
    result: {
      kind: 'refused',
      error: {
        code: 'conflict',
        reason:
          previous.kind === 'recorded'
            ? 'operation_id_conflict'
            : 'reconciliation_required',
        requestId: context.requestId,
      },
    },
    notice: null,
  };
}

/** Temporary boundary exercised with doubles until INT-Q-03 and API-Q-06 are resolved. */
export interface ConversationalCancellation {
  verifyConfirmation(
    scope: TransactionScope,
    context: OwnContext,
    input: OwnInput,
    identity: OperationIdentity,
    source: {
      claimId: string;
      status: CancellationTarget['status'];
      lateChange: LateChangeNotice | null;
    },
  ): Promise<
    { kind: 'verified'; lateAccepted: boolean } | { kind: 'invalid' | 'stale' }
  >;
  /**
   * Atomically reads or reserves the scoped ID. A concurrent caller waits for
   * settlement. Only the transaction that receives reserved can execute.
   */
  reserve(
    scope: TransactionScope,
    context: OwnContext,
    identity: OperationIdentity,
  ): Promise<CancellationObservation | { kind: 'reserved' }>;

  /** Reads a committed result without acquiring a reservation. */
  lookup(
    scope: TransactionScope,
    context: OwnContext,
    operationId: string,
  ): Promise<RecordedCancellationObservation | { kind: 'none' }>;

  /** Finalizes this scope's pending reservation once. Rollback discards both. */
  record(
    scope: TransactionScope,
    context: OwnContext,
    identity: OperationIdentity,
    outcome: RecordedCancellation,
  ): Promise<void>;
}

type CancelActor =
  | { kind: 'crm'; context: TenantContext; input: CancelBookingRequest }
  | {
      kind: 'customer';
      context: OwnContext;
      input: OwnInput;
      identity: OperationIdentity;
      support: ConversationalCancellation;
    };

const stateChanged = () => new CancellationRefused('conflict', 'state_changed');
const cancelPermission = 'bookings.cancel';

export class CancelBooking {
  constructor(
    private readonly permissions: PermissionChecker,
    private readonly transactions: TransactionRunner,
    private readonly bookings: BookingCancellation,
    private readonly isAdmin: (
      scope: TransactionScope,
      context: TenantContext,
    ) => Promise<boolean>,
    private readonly clock: () => Date = () => new Date(),
  ) {}

  async executeCrm(
    context: TenantContext,
    bookingId: string,
    input: CancelBookingRequest,
  ) {
    await this.requireCrmCancellation(context);
    return this.transactions.runInTenant(context.tenantId, async (scope) => {
      await this.requireCrmCancellationInScope(scope, context);
      return this.executeCrmInScope(scope, context, bookingId, input);
    });
  }

  requireCrmCancellation(context: TenantContext) {
    return this.permissions.require(context, cancelPermission);
  }

  requireCrmCancellationInScope(
    scope: TransactionScope,
    context: TenantContext,
  ) {
    return this.permissions.requireInScope(scope, context, cancelPermission);
  }

  async executeCrmInScope(
    scope: TransactionScope,
    context: TenantContext,
    bookingId: string,
    input: CancelBookingRequest,
  ) {
    if (
      input.adminException &&
      input.adminException.reason.trim().length === 0
    ) {
      throw new CancellationRefused('validation');
    }
    return this.cancel(scope, context.tenantId, bookingId, {
      kind: 'crm',
      context,
      input,
    });
  }

  executeOwn(
    context: OwnContext,
    input: OwnInput,
    identity: OperationIdentity,
    support: ConversationalCancellation,
  ): Promise<RecordedCancellation> {
    const { tenantId } = context.customer;
    return this.transactions.runInTenant(tenantId, async (scope) => {
      const previous = await support.reserve(scope, context, identity);
      if (previous.kind !== 'reserved') {
        return recoverCancellation(previous, context, identity);
      }

      let outcome: RecordedCancellation;
      try {
        const { result, notice } = await this.cancel(
          scope,
          tenantId,
          input.bookingId,
          {
            kind: 'customer',
            context,
            input,
            identity,
            support,
          },
        );
        outcome = { result: { kind: 'ok', value: result }, notice };
      } catch (error) {
        if (!(error instanceof CancellationRefused)) throw error;
        if (error.reason === 'state_changed') {
          const committed = await support.lookup(
            scope,
            context,
            identity.operationId,
          );
          if (committed.kind !== 'none') {
            return recoverCancellation(committed, context, identity);
          }
        }
        outcome = {
          result: {
            kind: 'refused',
            error: {
              code: error.code,
              ...(error.reason ? { reason: error.reason } : {}),
              requestId: context.requestId,
            },
          },
          notice: null,
        };
      }
      await support.record(scope, context, identity, outcome);
      return outcome;
    });
  }

  private async cancel(
    scope: TransactionScope,
    tenantId: string,
    bookingId: string,
    actor: CancelActor,
  ): Promise<CancellationSuccess> {
    const target = await this.bookings.lock(scope, tenantId, bookingId);
    if (!target) throw new CancellationRefused('not_found');
    const claim = target.claim;
    if (actor.kind === 'customer') {
      const { customer, scope: resourceScope } = actor.context;
      if (
        target.customerId !== customer.requesterId ||
        !claim ||
        (resourceScope.kind === 'RESTRICTED' &&
          !resourceScope.resourceIds.some(
            (id) => id.toLowerCase() === claim.resourceId,
          ))
      ) {
        throw new CancellationRefused('not_found');
      }
    }

    const hold = target.status === 'HOLD';
    if (
      !hold &&
      target.status !== 'CONFIRMED' &&
      target.status !== 'PENDING_PAYMENT_REVIEW'
    )
      throw stateChanged();
    if (!claim || claim.status !== 'ACTIVE')
      throw new Error('An occupying booking has no active claim');

    const now = this.clock();
    const cause = actor.kind === 'crm' ? actor.input.cause : 'CUSTOMER_REQUEST';
    const customerRequest = cause === 'CUSTOMER_REQUEST';
    const reason =
      actor.kind === 'crm' ? actor.input.reason?.trim() || null : null;
    if (cause === 'BUSINESS_OPERATIONAL' && !reason)
      throw new CancellationRefused('validation');
    if (
      hold &&
      (!target.holdExpiresAt ||
        now >= target.holdExpiresAt ||
        now >= claim.startAt)
    )
      throw stateChanged();
    if (customerRequest && now >= claim.startAt) throw stateChanged();

    const expected =
      actor.kind === 'crm' ? actor.input.expectedSourceSlot : undefined;
    if (
      expected &&
      (expected.resourceId.toLowerCase() !== claim.resourceId ||
        new Date(expected.startAt).getTime() !== claim.startAt.getTime())
    )
      throw stateChanged();

    const late =
      customerRequest &&
      !hold &&
      now.getTime() > claim.startAt.getTime() - target.noticeMinutes * 60_000;
    const lateChange: LateChangeNotice | null = late
      ? {
          noticeMinutes: target.noticeMinutes,
          startAt: claim.startAt.toISOString(),
          depositRefundPolicy: target.depositRefundPolicy,
        }
      : null;

    let adminExceptionReason: string | null = null;
    let accepted: boolean;
    if (actor.kind === 'crm') {
      const exception = actor.input.adminException;
      if (exception && !(await this.isAdmin(scope, actor.context))) {
        throw new CancellationRefused('forbidden', 'admin_only');
      }
      if (late && exception) adminExceptionReason = exception.reason;
      accepted = actor.input.acceptLateConsequence === true;
    } else {
      const proof = await actor.support.verifyConfirmation(
        scope,
        actor.context,
        actor.input,
        actor.identity,
        {
          claimId: claim.id,
          status: target.status,
          lateChange,
        },
      );
      if (proof.kind === 'stale') throw stateChanged();
      if (proof.kind !== 'verified')
        throw new CancellationRefused('conflict', 'confirmation_invalid');
      accepted =
        actor.input.lateAcceptanceId !== undefined && proof.lateAccepted;
    }
    if (lateChange && !accepted && !adminExceptionReason) {
      throw new CancellationRefused(
        'rule_violation',
        'late_change_requires_acceptance',
        lateChange,
      );
    }

    const operationId =
      actor.kind === 'customer' ? actor.identity.operationId : null;
    const memberId =
      actor.kind === 'crm' ? actor.context.actor.membershipId : null;
    await this.bookings.cancel(scope, {
      tenantId,
      target: { ...target, claim },
      now,
      cause,
      memberId,
      late,
      adminExceptionReason,
      reason,
    });

    const notice = hold
      ? ({
          kind: 'hold_abandoned',
          tenantId,
          operationId: operationId ?? bookingId,
          bookingId,
        } as const)
      : operationId
        ? ({
            version: '1.0',
            tenantId,
            operationId,
            bookingId,
            operation: 'CANCEL',
            confirmedAt: now.toISOString(),
          } as const)
        : null;
    return {
      result: {
        bookingId,
        status: 'CANCELLED',
        financialHandling:
          target.requiredDeposit !== null ||
          target.status === 'PENDING_PAYMENT_REVIEW'
            ? 'PERSONNEL_REQUIRED'
            : 'NONE',
      },
      notice,
    };
  }
}
