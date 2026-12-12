import { createHash } from 'node:crypto';
import type { DrizzleBookingCancellationRepository } from '../../../modules/bookings/adapters/out/persistence/drizzle-booking-cancellation-repository.js';
import type {
  AdmittedBookingOperationStore,
  BookingOperationKey,
} from '../../../modules/bookings/contracts/booking-operation-store.js';
import type { BookedPairPolicyReader } from '../../../modules/catalog/contracts/effective-booking-policy-reader.js';
import type { CustomerRestrictions } from '../../../modules/customers/contracts/customer-restrictions.js';
import type {
  ConversationAdmissionRefusal,
  ConversationAdmissionService,
} from '../../../modules/messaging/index.js';
import type { ScheduledAction } from '../../../platform/jobs/index.js';
import type {
  TransactionRunner,
  TransactionScope,
} from '../../../platform/transactions/transaction-runner.js';
import type {
  ConfirmConversationalHoldInput,
  ConfirmedConversationalHold,
  HoldCommand,
  HoldCommandContext,
  HoldOperationContext,
  HoldOperationIdentity,
  HoldOperationLookup,
  HoldOperationReconciliation,
  HoldRefusal,
  HoldResult,
} from '../../contracts/conversational-hold.js';

type ConfirmationResult = HoldResult<ConfirmedConversationalHold>;
type LockedHold = NonNullable<
  Awaited<ReturnType<DrizzleBookingCancellationRepository['lock']>>
>;

export function holdTermsFingerprint(
  bookingId: string,
  startAt: Date,
  endAt: Date,
  price: string,
  expiresAt: Date,
): string {
  return createHash('sha256')
    .update(
      JSON.stringify([
        bookingId,
        startAt.toISOString(),
        endAt.toISOString(),
        Number(price).toFixed(2),
        expiresAt.toISOString(),
      ]),
    )
    .digest('hex');
}

export function holdAdmissionRefusal(
  requestId: string,
  reason: ConversationAdmissionRefusal,
): HoldRefusal {
  switch (reason) {
    case 'invalid_request':
      return { requestId, code: 'validation', reason: 'invalid_arguments' };
    case 'unauthorized_connection':
    case 'connection_retired':
    case 'requester_not_found':
      return { requestId, code: 'forbidden' };
    default:
      return { requestId, code: 'conflict', reason };
  }
}

function refused(
  requestId: string,
  reason: string,
  code: HoldRefusal['code'] = 'conflict',
): ConfirmationResult {
  return { kind: 'refused', error: { requestId, code, reason } };
}

export class HoldLifecycle {
  constructor(
    private readonly transactions: TransactionRunner,
    private readonly admissions: Pick<
      ConversationAdmissionService,
      'admitInScope' | 'findAdmissionInScope'
    >,
    private readonly operations: AdmittedBookingOperationStore,
    private readonly bookings: Pick<
      DrizzleBookingCancellationRepository,
      'lock' | 'transitionHold'
    >,
    private readonly restrictions: Pick<CustomerRestrictions, 'readActiveKind'>,
    private readonly policies: BookedPairPolicyReader,
    private readonly now: () => Date = () => new Date(),
    private readonly retentionDays = 30,
  ) {}

  async confirmHoldWithoutDeposit(
    context: HoldCommandContext,
    input: ConfirmConversationalHoldInput,
    identity: HoldOperationIdentity,
    signal?: AbortSignal,
  ): Promise<ConfirmationResult> {
    const { customer, requestId, batchId } = context;
    const key: BookingOperationKey = {
      tenantId: customer.tenantId,
      requesterId: customer.requesterId,
      command: 'confirmHoldWithoutDeposit',
      operationId: identity.operationId,
    };
    if (!batchId) return refused(requestId, 'invalid_arguments', 'validation');
    return this.transactions.runInTenant(key.tenantId, async (scope) => {
      signal?.throwIfAborted();
      const admission = await this.admissions.admitInScope(scope, {
        ...customer,
        ...key,
        ...identity,
        batchId,
        confirmation: { confirmationId: input.confirmationId },
        target: {
          command: 'confirmHoldWithoutDeposit',
          bookingId: input.bookingId,
        },
      });
      if (admission.kind === 'refused') {
        return {
          kind: 'refused',
          error: holdAdmissionRefusal(requestId, admission.reason),
        };
      }
      const binding = {
        admissionId: admission.admissionId,
        inputFingerprint: identity.inputFingerprint,
      };
      const previous = admission.replayed
        ? await this.operations.lookupAdmitted(scope, key, binding, this.now())
        : await this.operations.reserveAdmitted(
            scope,
            key,
            binding,
            this.now(),
          );
      if (previous.kind === 'recorded')
        return previous.result as ConfirmationResult;
      if (previous.kind !== 'reserved') {
        return refused(
          requestId,
          previous.kind === 'operation_id_conflict'
            ? previous.kind
            : 'reconciliation_required',
        );
      }

      const target = await this.bookings.lock(
        scope,
        key.tenantId,
        input.bookingId,
      );
      const now = this.now();
      const result = await this.confirmLocked(
        scope,
        context,
        target,
        admission,
        now,
      );
      await this.operations.recordAdmitted(
        scope,
        key,
        binding,
        result,
        new Date(now.getTime() + this.retentionDays * 86_400_000),
        result.kind === 'ok'
          ? { bookingId: result.value.bookingId, confirmedAt: now }
          : undefined,
      );
      return result;
    });
  }

  private async confirmLocked(
    scope: TransactionScope,
    context: HoldCommandContext,
    target: LockedHold | null,
    admission: Extract<
      Awaited<ReturnType<ConversationAdmissionService['admitInScope']>>,
      { kind: 'admitted' }
    >,
    now: Date,
  ): Promise<ConfirmationResult> {
    const {
      customer: { tenantId, requesterId },
      requestId,
    } = context;
    if (
      !target ||
      target.customerId !== requesterId.toLowerCase() ||
      target.origin !== 'WHATSAPP'
    ) {
      return refused(requestId, 'booking_not_found', 'not_found');
    }
    if (
      target.status === 'EXPIRED' ||
      (target.holdExpiresAt && target.holdExpiresAt <= now)
    ) {
      return refused(requestId, 'state_changed');
    }
    const { claim, holdExpiresAt } = target;
    if (
      target.status !== 'HOLD' ||
      !holdExpiresAt ||
      claim?.status !== 'ACTIVE'
    ) {
      return refused(requestId, 'state_changed');
    }
    if (
      admission.scope.kind === 'RESTRICTED' &&
      !admission.scope.resourceIds.includes(claim.resourceId)
    ) {
      return refused(requestId, 'booking_not_found', 'not_found');
    }
    if (claim.startAt <= now) return refused(requestId, 'state_changed');
    if (
      admission.confirmedTermsFingerprint !==
      holdTermsFingerprint(
        target.id,
        claim.startAt,
        claim.endAt,
        target.agreedPrice,
        holdExpiresAt,
      )
    ) {
      return refused(requestId, 'confirmation_stale');
    }
    const restriction = await this.restrictions.readActiveKind(
      scope,
      tenantId,
      requesterId,
    );
    if (restriction === 'BLOCKED')
      return refused(requestId, 'requester_not_eligible', 'rule_violation');
    if (restriction === 'FULL_PREPAYMENT')
      return refused(requestId, 'deposit_required', 'rule_violation');
    const policy = await this.policies.readBookedPair(scope, {
      tenantId,
      serviceId: target.serviceId,
      resourceId: claim.resourceId,
    });
    if (
      Number(target.requiredDeposit) > 0 ||
      policy.deposit.mode !== 'DISABLED'
    ) {
      return refused(requestId, 'deposit_required', 'rule_violation');
    }
    await this.bookings.transitionHold(scope, {
      tenantId,
      bookingId: target.id,
      claimId: claim.id,
      now,
      status: 'CONFIRMED',
    });
    return { kind: 'ok', value: { bookingId: target.id, status: 'CONFIRMED' } };
  }

  async expire(action: ScheduledAction): Promise<void> {
    await this.transactions.runInTenant(action.tenantId, async (scope) => {
      const target = await this.bookings.lock(
        scope,
        action.tenantId,
        action.targetId,
      );
      if (
        target?.status !== 'HOLD' ||
        target.origin !== 'WHATSAPP' ||
        target.holdExpiresAt?.toISOString() !== action.generation ||
        target.holdReleaseDueAt?.toISOString() !== action.dueAt
      )
        return;
      const now = this.now();
      if (now < target.holdReleaseDueAt)
        throw new Error('HOLD release is not due');
      if (target.claim?.status !== 'ACTIVE')
        throw new Error('HOLD release requires the active claim');
      await this.bookings.transitionHold(scope, {
        tenantId: action.tenantId,
        bookingId: target.id,
        claimId: target.claim.id,
        now,
        status: 'EXPIRED',
      });
    });
  }

  async lookup(
    context: HoldOperationContext,
    command: HoldCommand,
    operationId: string,
    signal?: AbortSignal,
    inputFingerprint?: string,
  ): Promise<HoldOperationLookup> {
    const { customer } = context;
    const key: BookingOperationKey = {
      tenantId: customer.tenantId,
      requesterId: customer.requesterId,
      command,
      operationId,
    };
    return this.transactions.runInTenant(key.tenantId, async (scope) => {
      signal?.throwIfAborted();
      const admission = await this.admissions.findAdmissionInScope(scope, {
        ...customer,
        ...key,
        inputFingerprint,
      });
      if (admission.kind !== 'admitted') return admission;
      const result = await this.operations.lookupAdmitted(
        scope,
        key,
        admission,
        this.now(),
      );
      if (result.kind === 'recorded') return result as HoldOperationLookup;
      if (result.kind === 'none')
        return {
          kind: 'uncertain',
          inputFingerprint: admission.inputFingerprint,
        };
      return result;
    });
  }

  async reconcile(
    context: HoldOperationContext,
    command: HoldCommand,
    operationId: string,
    inputFingerprint: string,
    signal?: AbortSignal,
  ): Promise<HoldOperationReconciliation> {
    const observed = await this.lookup(
      context,
      command,
      operationId,
      signal,
      inputFingerprint,
    );
    if (observed.kind === 'recorded')
      return { kind: 'resolved', result: observed.result };
    if (observed.kind === 'retention_expired') return observed;
    return { kind: 'unresolved' };
  }
}
