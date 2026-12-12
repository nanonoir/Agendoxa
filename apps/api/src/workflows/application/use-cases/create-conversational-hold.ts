import type {
  BookingClaimPreparation,
  BookingClaimPreparer,
  PreparedBookingClaim,
} from '../../../modules/bookings/contracts/booking-claim-preparer.js';
import { BookingChangeError } from '../../../modules/bookings/contracts/booking-change-error.js';
import type {
  AdmittedBookingOperationStore,
  BookingOperationKey,
  BookingOperationStore,
} from '../../../modules/bookings/contracts/booking-operation-store.js';
import type { ConversationalHoldWriter } from '../../../modules/bookings/contracts/conversational-hold-writer.js';
import { BookingSelectionError } from '../../../modules/bookings/contracts/crm-booking-occupancy.js';
import {
  createScheduledAction,
  type SchedulerPort,
} from '../../../platform/jobs/index.js';
import type {
  TransactionRunner,
  TransactionScope,
} from '../../../platform/transactions/transaction-runner.js';
import type {
  AcquiredConversationalHold,
  CreateConversationalHoldInput,
  HoldCommandContext,
  HoldOperationIdentity,
  HoldRefusal,
  HoldResult,
} from '../../contracts/conversational-hold.js';

type AcquisitionResult = HoldResult<AcquiredConversationalHold>;
type RefusalReason = Extract<
  BookingClaimPreparation,
  { kind: 'refused' }
>['reason'];
type HoldTerms = Pick<
  AcquiredConversationalHold['terms'],
  'currency' | 'cancellationPolicy' | 'reschedulePolicy'
> & {
  readonly serviceName: string;
  readonly resourceName: string;
  readonly collectionMode: Parameters<
    ConversationalHoldWriter['insertHold']
  >[1]['collectionModeSnapshot'];
};

/** Scoped participants supplied by the eventual owner composition. */
export interface HoldAcquisitionSupport {
  verifyAdmission(
    scope: TransactionScope,
    context: HoldCommandContext,
    input: CreateConversationalHoldInput,
    identity: HoldOperationIdentity,
  ): Promise<
    | {
        readonly kind: 'verified';
        readonly scope: HoldCommandContext['scope'];
        readonly confirmationId: string;
        readonly admission?: {
          readonly admissionId: string;
          readonly replayed: boolean;
        };
        readonly restriction: 'NONE' | 'BLOCKED' | 'FULL_PREPAYMENT';
      }
    | { readonly kind: 'refused'; readonly error: HoldRefusal }
  >;
  readTerms(
    scope: TransactionScope,
    context: HoldCommandContext,
    serviceId: string,
    claim: PreparedBookingClaim,
  ): Promise<HoldTerms>;
  /** Messaging binds its reference to the acquired booking and terms on this scope. */
  bindConfirmation(
    scope: TransactionScope,
    context: HoldCommandContext,
    identity: HoldOperationIdentity,
    hold: AcquiredConversationalHold,
  ): Promise<void>;
}

interface HoldAcquisitionOptions {
  readonly now?: () => Date;
  readonly expiryMarginSeconds?: number;
  readonly resultRetentionDays?: number;
  readonly admittedOperations?: AdmittedBookingOperationStore;
}

function refusal(
  requestId: string,
  code: HoldRefusal['code'],
  reason?: string,
): AcquisitionResult {
  return {
    kind: 'refused',
    error: { requestId, code, ...(reason && { reason }) },
  };
}

function refuseSelection(
  requestId: string,
  reason: RefusalReason,
): AcquisitionResult {
  switch (reason) {
    case 'not_found':
      return refusal(requestId, 'not_found');
    case 'invalid_query':
      return refusal(requestId, 'validation', 'invalid_arguments');
    case 'slot_unavailable':
      return refusal(requestId, 'conflict', reason);
    case 'customer_blocked_requires_acknowledgement':
      return refusal(requestId, 'rule_violation', 'requester_not_eligible');
    default:
      return refusal(requestId, 'rule_violation', reason);
  }
}

const holdDurationMs = 10 * 60_000;
const dayMs = 24 * 60 * 60_000;

export class CreateConversationalHold {
  private readonly now: () => Date;
  private readonly expiryMarginSeconds: number;
  private readonly resultRetentionDays: number;

  constructor(
    private readonly transactions: TransactionRunner,
    private readonly claims: BookingClaimPreparer,
    private readonly bookings: ConversationalHoldWriter,
    private readonly operations: BookingOperationStore,
    private readonly scheduler: SchedulerPort,
    private readonly support: HoldAcquisitionSupport,
    private readonly options: HoldAcquisitionOptions = {},
  ) {
    this.now = options.now ?? (() => new Date());
    this.expiryMarginSeconds = options.expiryMarginSeconds ?? 15;
    this.resultRetentionDays = options.resultRetentionDays ?? 30;
    if (
      !Number.isSafeInteger(this.expiryMarginSeconds) ||
      this.expiryMarginSeconds < 0 ||
      !Number.isSafeInteger(this.resultRetentionDays) ||
      this.resultRetentionDays < 1
    ) {
      throw new Error('Invalid conversational HOLD timing configuration');
    }
  }

  async createHold(
    context: HoldCommandContext,
    input: CreateConversationalHoldInput,
    identity: HoldOperationIdentity,
    signal?: AbortSignal,
  ): Promise<AcquisitionResult> {
    const {
      customer: { tenantId, requesterId },
      requestId,
    } = context;
    const { operationId, inputFingerprint } = identity;
    const key: BookingOperationKey = {
      tenantId,
      requesterId,
      command: 'createHold',
      operationId,
    };
    try {
      return await this.transactions.runInTenant(tenantId, async (scope) => {
        signal?.throwIfAborted();
        const admission = await this.support.verifyAdmission(
          scope,
          context,
          input,
          identity,
        );
        if (admission.kind === 'refused') return admission;
        const store = this.options.admittedOperations;
        const binding = admission.admission && {
          admissionId: admission.admission.admissionId,
          inputFingerprint,
        };
        if (store && !binding)
          throw new Error('HOLD acquisition requires a Messaging admission');
        const now = this.now();
        const previous =
          store && binding
            ? admission.admission?.replayed
              ? await store.lookupAdmitted(scope, key, binding, now)
              : await store.reserveAdmitted(scope, key, binding, now)
            : await this.operations.reserve(scope, key, inputFingerprint, now);
        if (previous.kind === 'retention_expired' || previous.kind === 'none') {
          return refusal(requestId, 'conflict', 'reconciliation_required');
        }
        if (previous.kind === 'operation_id_conflict') {
          return refusal(requestId, 'conflict', 'operation_id_conflict');
        }
        if (previous.kind !== 'reserved') {
          if (previous.inputFingerprint !== inputFingerprint) {
            return refusal(requestId, 'conflict', 'operation_id_conflict');
          }
          return previous.kind === 'recorded'
            ? (previous.result as AcquisitionResult)
            : refusal(requestId, 'conflict', 'reconciliation_required');
        }

        const result = await this.acquire(
          scope,
          context,
          input,
          identity,
          admission,
        );
        const expiresAt = new Date(
          this.now().getTime() + this.resultRetentionDays * dayMs,
        );
        if (store && binding)
          await store.recordAdmitted(scope, key, binding, result, expiresAt);
        else
          await this.operations.record(
            scope,
            key,
            inputFingerprint,
            result,
            expiresAt,
          );
        return result;
      });
    } catch (error) {
      // An acquisition error after inserting the booking must leave the transaction first.
      if (
        error instanceof BookingChangeError ||
        error instanceof BookingSelectionError
      ) {
        return refuseSelection(requestId, error.reason);
      }
      throw error;
    }
  }

  private async acquire(
    scope: TransactionScope,
    context: HoldCommandContext,
    input: CreateConversationalHoldInput,
    identity: HoldOperationIdentity,
    admission: Extract<
      Awaited<ReturnType<HoldAcquisitionSupport['verifyAdmission']>>,
      { kind: 'verified' }
    >,
  ): Promise<AcquisitionResult> {
    const { tenantId, connectionId, requesterId } = context.customer;
    const { requestId } = context;
    const { serviceId, resource } = input.slot;
    if (admission.restriction === 'BLOCKED')
      return refusal(requestId, 'rule_violation', 'requester_not_eligible');
    if (admission.restriction === 'FULL_PREPAYMENT')
      return refusal(requestId, 'rule_violation', 'deposit_required');

    const startAt = new Date(input.slot.startAt);
    if (!Number.isFinite(startAt.getTime()))
      return refusal(requestId, 'validation', 'invalid_arguments');
    const claim = await this.claims.prepare(
      scope,
      {
        kind: 'whatsapp',
        tenantId,
        connectionId,
        requesterId,
        scope: admission.scope,
      },
      requesterId,
      { serviceId, resource, startAt },
      { requireNoDeposit: true },
    );
    if (claim.kind === 'refused')
      return refuseSelection(requestId, claim.reason);

    const terms = await this.support.readTerms(
      scope,
      context,
      serviceId,
      claim,
    );
    const acquiredAt = this.now();
    const holdExpiresAt = new Date(acquiredAt.getTime() + holdDurationMs);
    const holdReleaseDueAt = new Date(
      holdExpiresAt.getTime() + this.expiryMarginSeconds * 1000,
    );
    const bookingId = await this.bookings.insertHold(scope, {
      tenantId,
      customerId: requesterId,
      serviceId,
      ...(input.attendeeName !== undefined && {
        attendeeName: input.attendeeName,
      }),
      agreedPrice: claim.terms.basePrice,
      noticeSnapshot: claim.terms.noticeSnapshot,
      depositRefundPolicySnapshot: claim.terms.depositRefundPolicySnapshot,
      collectionModeSnapshot: terms.collectionMode,
      acquiredAt,
      holdExpiresAt,
      holdReleaseDueAt,
    });
    await claim.acquire(scope, bookingId);
    await this.bookings.appendHoldCreated(scope, {
      tenantId,
      bookingId,
      occurredAt: acquiredAt,
    });
    const hold: AcquiredConversationalHold = {
      booking: {
        id: bookingId,
        serviceName: terms.serviceName,
        resourceName: terms.resourceName,
        startAt: claim.startAt.toISOString(),
        endAt: claim.endAt.toISOString(),
        ...(input.attendeeName !== undefined && {
          attendeeName: input.attendeeName,
        }),
        status: 'HOLD',
      },
      terms: {
        totalPrice: claim.terms.basePrice,
        currency: terms.currency,
        requiredDeposit: '0.00',
        cancellationPolicy: terms.cancellationPolicy,
        reschedulePolicy: terms.reschedulePolicy,
      },
      holdExpiresAt: holdExpiresAt.toISOString(),
      confirmationId: admission.confirmationId,
      payment: { kind: 'NOT_REQUIRED' },
    };
    await this.support.bindConfirmation(scope, context, identity, hold);
    await this.scheduler.enqueue(
      scope,
      createScheduledAction({
        kind: 'booking.hold-expiry.v1',
        tenantId,
        targetId: bookingId,
        generation: hold.holdExpiresAt,
        dueAt: holdReleaseDueAt.toISOString(),
      }),
    );
    return { kind: 'ok', value: hold };
  }
}
