import {
  BookingMutationRefused as CancellationRefused,
  recordBookingChange,
  type BookingChangeOperationStore,
} from './recorded-booking-change.js';
export { BookingMutationRefused as CancellationRefused } from './recorded-booking-change.js';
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

export interface CancellationSuccess {
  readonly result: CancelledBooking;
  readonly notice: BookingChangeNoticeFact | HoldAbandonedOutcome | null;
}

type RecordedCancellation = {
  readonly result: OwnResult;
  readonly notice: CancellationSuccess['notice'];
};

/** Temporary boundary exercised with doubles until INT-Q-03 and API-Q-06 are resolved. */
export interface ConversationalCancellation extends BookingChangeOperationStore<
  OwnContext,
  RecordedCancellation
> {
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
    return this.transactions.runInTenant(tenantId, (scope) =>
      recordBookingChange(
        scope,
        context,
        identity,
        support,
        async () => {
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
          return { result: { kind: 'ok', value: result }, notice };
        },
        (error) => ({ result: { kind: 'refused', error }, notice: null }),
      ),
    );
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
          Number(target.requiredDeposit) > 0 ||
          target.status === 'PENDING_PAYMENT_REVIEW'
            ? 'PERSONNEL_REQUIRED'
            : 'NONE',
      },
      notice,
    };
  }
}
