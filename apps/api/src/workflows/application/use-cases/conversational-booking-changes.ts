// Conversational cancellation and rescheduling (RES-04a I10, AGT-03b). Joins the
// RES-04a workflows to Messaging: preparation records what the customer is asked,
// execution admits the command against their answer, and the committed result
// stays recoverable together with its internal notice fact.

import { createHash, randomUUID } from 'node:crypto';
import type {
  AdmittedBookingOperationStore,
  BookingOperationKey,
} from '../../../modules/bookings/contracts/booking-operation-store.js';
import type {
  BookingCancellation,
  CancellationTarget,
} from '../../../modules/bookings/contracts/booking-cancellation.js';
import type { BookingClaimPreparer } from '../../../modules/bookings/contracts/booking-claim-preparer.js';
import type { BookingReschedule } from '../../../modules/bookings/contracts/booking-reschedule.js';
import type { BookingCatalogNamesReader } from '../../../modules/catalog/contracts/booking-catalog-names-reader.js';
import type { BookedPairPolicyReader } from '../../../modules/catalog/contracts/effective-booking-policy-reader.js';
import type { CustomerRestrictions } from '../../../modules/customers/contracts/customer-restrictions.js';
import type {
  ConfirmationAction,
  ConversationAdmission,
  ConversationAdmissionRefusal,
  ConversationAdmissionService,
  ConversationConfirmationService,
  MessagingIntakeRepository,
} from '../../../modules/messaging/index.js';
import type { TenantTimezoneReader } from '../../../modules/tenants/contracts/tenant-timezone-reader.js';
import { toLocalMoment } from '../../../modules/agent/runtime/local-time.js';
import type {
  TransactionRunner,
  TransactionScope,
} from '../../../platform/transactions/transaction-runner.js';
import type {
  BookingChangeIdentity,
  BookingChangeNoticeFact,
  BookingChangeOperationContext,
  BookingChangeRefusal,
  BookingChangeResult,
  ConversationalBookingChangesFacade,
  HoldAbandonedOutcome,
} from '../../contracts/conversational-booking-changes.js';
import { lookupAdmittedOperation } from './admitted-operation-recovery.js';
import type { CancelBooking } from './cancel-booking.js';
import { holdTermsFingerprint } from './hold-lifecycle.js';
import {
  BookingMutationRefused,
  type BookingChangeOperationStore,
} from './recorded-booking-change.js';
import type { RescheduleBooking } from './reschedule-booking.js';

/** How long an asked question can be answered. A HOLD is bounded by its own expiry. */
export const CHANGE_CONFIRMATION_MS = 10 * 60_000;

type Facade = ConversationalBookingChangesFacade;
type Context = Parameters<Facade['cancelOwnBooking']>[0] & {
  readonly batchId?: string;
};
type CancelInput = Parameters<Facade['cancelOwnBooking']>[1];
type RescheduleInput = Parameters<Facade['rescheduleOwnBooking']>[1];
type CancelValue = Extract<
  Awaited<ReturnType<Facade['cancelOwnBooking']>>,
  { kind: 'ok' }
>['value'];
type RescheduleValue = Extract<
  Awaited<ReturnType<Facade['rescheduleOwnBooking']>>,
  { kind: 'ok' }
>['value'];
type Prepared = Awaited<ReturnType<Facade['prepareCustomerAction']>>;
type ChangeAction = Parameters<Facade['prepareCustomerAction']>[1]['action'];
export type CustomerChangeAction =
  ChangeAction | { readonly kind: 'CONFIRM_HOLD'; readonly bookingId: string };
type ChangeCommand = Parameters<Facade['lookup']>[1];
type Admitted = Extract<ConversationAdmission, { kind: 'admitted' }>;
type Resources = Context['scope'];
type BookingChangeNotice = BookingChangeNoticeFact | HoldAbandonedOutcome;

/** Rolls the whole attempt back: nothing is consumed or recorded. */
class AdmissionRefused extends Error {
  constructor(readonly refusal: BookingChangeRefusal) {
    super('booking_change_admission_refused');
  }
}

function refusal(
  requestId: string,
  code: BookingChangeRefusal['code'],
  reason?: string,
): { kind: 'refused'; error: BookingChangeRefusal } {
  return {
    kind: 'refused',
    error: { code, ...(reason && { reason }), requestId },
  };
}

function admissionRefusal(
  requestId: string,
  reason: ConversationAdmissionRefusal,
): BookingChangeRefusal {
  switch (reason) {
    case 'invalid_request':
      return refusal(requestId, 'validation', 'invalid_arguments').error;
    case 'unauthorized_connection':
    case 'connection_retired':
    case 'requester_not_found':
      return refusal(requestId, 'forbidden').error;
    case 'confirmation_stale':
      return refusal(requestId, 'conflict', 'state_changed').error;
    case 'late_acceptance_required':
      return refusal(
        requestId,
        'rule_violation',
        'late_change_requires_acceptance',
      ).error;
    case 'proof_required':
      return refusal(requestId, 'conflict', 'confirmation_invalid').error;
    case 'intent_already_admitted':
      return refusal(requestId, 'conflict', 'reconciliation_required').error;
    default:
      return refusal(requestId, 'conflict', reason).error;
  }
}

function fingerprint(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

/** The claim pins resource and interval: a move always writes a new one. */
function cancellationFingerprint(
  bookingId: string,
  claimId: string,
  status: CancellationTarget['status'],
): string {
  return fingerprint(['cancel', bookingId.toLowerCase(), claimId, status]);
}

/** Everything the customer is told about the move, resolved resource included. */
function rescheduleFingerprint(
  bookingId: string,
  sourceClaimId: string,
  destination: {
    readonly resourceId: string;
    readonly serviceId: string;
    readonly startAt: string;
    readonly endAt: string;
    readonly price: string;
    readonly noticeMinutes: number;
    readonly depositRefundPolicy: string | null;
  },
): string {
  return fingerprint([
    'reschedule',
    bookingId.toLowerCase(),
    sourceClaimId,
    destination.resourceId,
    destination.serviceId,
    new Date(destination.startAt).toISOString(),
    new Date(destination.endAt).toISOString(),
    Number(destination.price).toFixed(2),
    destination.noticeMinutes,
    destination.depositRefundPolicy,
  ]);
}

function noticePeriod(minutes: number): string {
  if (minutes % 60 !== 0) return `${minutes} minutos`;
  return minutes === 60 ? '1 hora' : `${minutes / 60} horas`;
}

function inScope(scope: Resources, resourceId: string): boolean {
  return (
    scope.kind === 'GENERAL' ||
    scope.resourceIds.some((id) => id.toLowerCase() === resourceId)
  );
}

export class ConversationalBookingChanges implements Facade {
  constructor(
    private readonly transactions: TransactionRunner,
    private readonly admissions: Pick<
      ConversationAdmissionService,
      'admitInScope' | 'findAdmissionInScope'
    >,
    private readonly confirmations: Pick<
      ConversationConfirmationService,
      'issueInScope'
    >,
    private readonly conversations: Pick<
      MessagingIntakeRepository,
      'findConversationForUpdate'
    >,
    private readonly operations: AdmittedBookingOperationStore,
    private readonly bookings: Pick<BookingCancellation, 'lock'>,
    private readonly moves: Pick<BookingReschedule, 'countMoves'>,
    private readonly claims: BookingClaimPreparer,
    private readonly policies: BookedPairPolicyReader,
    private readonly restrictions: Pick<CustomerRestrictions, 'readActiveKind'>,
    private readonly names: BookingCatalogNamesReader,
    private readonly timezones: TenantTimezoneReader,
    private readonly cancellation: Pick<CancelBooking, 'executeOwn'>,
    private readonly rescheduling: Pick<RescheduleBooking, 'executeOwn'>,
    private readonly retentionDays = 30,
    private readonly now: () => Date = () => new Date(),
  ) {}

  /**
   * Writes no booking, claim or rotation cursor: only what is about to be asked.
   * The same checks run again, under lock, when the command executes.
   */
  async prepareCustomerAction(
    context: Context,
    { action }: { readonly action: CustomerChangeAction },
    signal?: AbortSignal,
  ): Promise<Prepared> {
    const { customer, requestId, batchId } = context;
    const { tenantId } = customer;
    if (!batchId) return refusal(requestId, 'validation', 'invalid_arguments');
    return this.transactions.runInTenant(tenantId, async (scope) => {
      signal?.throwIfAborted();
      // Conversation before booking, the order admission takes.
      const conversation = await this.conversations.findConversationForUpdate(
        scope,
        tenantId,
        customer.conversationId,
      );
      if (conversation?.customerId !== customer.requesterId)
        return refusal(requestId, 'not_found');
      const target = await this.bookings.lock(
        scope,
        tenantId,
        action.bookingId,
      );
      const claim = target?.claim;
      if (
        !target ||
        !claim ||
        target.customerId !== customer.requesterId.toLowerCase() ||
        !inScope(context.scope, claim.resourceId)
      )
        return refusal(requestId, 'not_found');

      const now = this.now();
      const hold = target.status === 'HOLD';
      const allowed =
        action.kind === 'CONFIRM_HOLD'
          ? hold
          : action.kind === 'CANCEL'
            ? hold ||
              target.status === 'CONFIRMED' ||
              target.status === 'PENDING_PAYMENT_REVIEW'
            : target.status === 'CONFIRMED';
      if (
        !allowed ||
        claim.status !== 'ACTIVE' ||
        claim.startAt <= now ||
        (hold && (!target.holdExpiresAt || target.holdExpiresAt <= now))
      )
        return refusal(requestId, 'conflict', 'state_changed');

      const timezone = await this.timezones.read(scope, tenantId);
      const when = (instant: Date) => {
        const { day, time } = toLocalMoment(instant.toISOString(), timezone);
        return `${day} a las ${time}`;
      };
      const described = async (serviceId: string, resourceId: string) => {
        const labels = await this.names.read(
          tenantId,
          { serviceIds: [serviceId], resourceIds: [resourceId] },
          scope,
        );
        const service = labels.services.get(serviceId);
        const resource = labels.resources.get(resourceId)?.name;
        if (!service || !resource)
          throw new Error('Catalog names for the booking are missing');
        return { service, resource };
      };
      const source = await described(target.serviceId, claim.resourceId);
      const current = `${source.service} con ${source.resource}, ${when(claim.startAt)}`;

      let asked: ConfirmationAction;
      let termsFingerprint: string;
      let summary: string;
      let late = false;
      if (action.kind === 'CONFIRM_HOLD') {
        asked = {
          command: 'confirmHoldWithoutDeposit',
          bookingId: target.id,
        };
        termsFingerprint = holdTermsFingerprint(
          target.id,
          claim.startAt,
          claim.endAt,
          target.agreedPrice,
          target.holdExpiresAt!,
        );
        summary = `Tenés pendiente la reserva de ${current}`;
      } else if (action.kind === 'CANCEL') {
        asked = { command: 'cancelOwnBooking', bookingId: target.id };
        termsFingerprint = cancellationFingerprint(
          target.id,
          claim.id,
          target.status,
        );
        late = !hold && this.isLate(now, claim.startAt, target.noticeMinutes);
        summary = `Está pendiente la cancelación de tu turno de ${current}`;
      } else {
        const move = await this.prepareMove(
          scope,
          context,
          target,
          claim,
          action,
        );
        if (move.kind === 'refused') return move;
        asked = {
          command: 'rescheduleOwnBooking',
          bookingId: target.id,
          slot: action.slot,
        };
        termsFingerprint = rescheduleFingerprint(
          target.id,
          claim.id,
          move.destination,
        );
        late =
          !move.noOp && this.isLate(now, claim.startAt, target.noticeMinutes);
        const destination = await described(
          move.destination.serviceId,
          move.destination.resourceId,
        );
        const price = Number(move.destination.price).toLocaleString('es-AR');
        summary = `El cambio pendiente es de ${current} a ${destination.service} con ${destination.resource}, ${when(new Date(move.destination.startAt))}, por $${price}`;
      }

      const lateAcceptance = late
        ? {
            acceptanceId: randomUUID(),
            notice:
              `Atención: faltan menos de ${noticePeriod(target.noticeMinutes)} para el turno, así que queda registrado como un cambio fuera de término.` +
              (Number(target.requiredDeposit) > 0
                ? ' La seña la revisa una persona del equipo.'
                : ''),
          }
        : undefined;
      const confirmationId = randomUUID();
      const deadline = now.getTime() + CHANGE_CONFIRMATION_MS;
      const issued = await this.confirmations.issueInScope(scope, {
        tenantId,
        connectionId: customer.connectionId,
        conversationId: customer.conversationId,
        requesterId: customer.requesterId,
        batchId,
        confirmationId,
        action: asked,
        termsFingerprint,
        expiresAt: hold
          ? target.holdExpiresAt!
          : new Date(Math.min(deadline, claim.startAt.getTime())),
        ...(lateAcceptance && { lateAcceptance }),
      });
      if (issued === 'refused')
        throw new Error('Messaging refused to issue the confirmation');
      return {
        kind: 'ok' as const,
        value: {
          confirmationId,
          summary,
          ...(lateAcceptance && { lateConsequence: lateAcceptance }),
        },
      };
    });
  }

  cancelOwnBooking(
    context: Context,
    input: CancelInput,
    identity: BookingChangeIdentity,
    signal?: AbortSignal,
  ): Promise<BookingChangeResult<CancelValue>> {
    return this.admitted<CancelValue, BookingChangeNotice>(
      'cancelOwnBooking',
      context,
      input,
      { command: 'cancelOwnBooking', bookingId: input.bookingId },
      signal,
      async (store, admitted) => {
        const { result } = await this.cancellation.executeOwn(
          context,
          input,
          identity,
          {
            ...store,
            verifyConfirmation: (_scope, _ctx, _input, _identity, source) =>
              Promise.resolve(
                admitted().confirmedTermsFingerprint ===
                  cancellationFingerprint(
                    input.bookingId,
                    source.claimId,
                    source.status,
                  )
                  ? {
                      kind: 'verified' as const,
                      lateAccepted: admitted().lateAccepted === true,
                    }
                  : { kind: 'stale' as const },
              ),
          },
        );
        return result;
      },
    );
  }

  rescheduleOwnBooking(
    context: Context,
    input: RescheduleInput,
    identity: BookingChangeIdentity,
    signal?: AbortSignal,
  ): Promise<BookingChangeResult<RescheduleValue>> {
    return this.admitted<RescheduleValue, BookingChangeNoticeFact>(
      'rescheduleOwnBooking',
      context,
      input,
      {
        command: 'rescheduleOwnBooking',
        bookingId: input.bookingId,
        slot: input.slot,
      },
      signal,
      async (store, admitted) => {
        const { result } = await this.rescheduling.executeOwn(
          context,
          input,
          identity,
          {
            ...store,
            verifyConfirmation: async (
              scope,
              _ctx,
              _input,
              _identity,
              terms,
            ) => {
              await this.requireEligible(
                scope,
                context.customer.tenantId,
                context.customer.requesterId,
              );
              return admitted().confirmedTermsFingerprint ===
                rescheduleFingerprint(
                  input.bookingId,
                  terms.sourceClaimId,
                  terms.destination,
                )
                ? {
                    kind: 'verified',
                    lateAccepted: admitted().lateAccepted === true,
                  }
                : { kind: 'stale' };
            },
          },
        );
        return result;
      },
    );
  }

  async lookup(
    context: BookingChangeOperationContext,
    command: ChangeCommand,
    operationId: string,
    signal?: AbortSignal,
    inputFingerprint?: string,
  ): ReturnType<Facade['lookup']> {
    const observed = await lookupAdmittedOperation(
      {
        transactions: this.transactions,
        admissions: this.admissions,
        operations: this.operations,
        now: this.now,
      },
      context,
      command,
      operationId,
      signal,
      inputFingerprint,
    );
    return observed as Awaited<ReturnType<Facade['lookup']>>;
  }

  async reconcile(
    context: BookingChangeOperationContext,
    command: ChangeCommand,
    operationId: string,
    inputFingerprint: string,
    signal?: AbortSignal,
  ): ReturnType<Facade['reconcile']> {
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

  private isLate(now: Date, startAt: Date, noticeMinutes: number): boolean {
    return now.getTime() > startAt.getTime() - noticeMinutes * 60_000;
  }

  /** A restriction never blocks releasing a slot, only taking a new one. */
  private async requireEligible(
    scope: TransactionScope,
    tenantId: string,
    requesterId: string,
  ): Promise<void> {
    const restriction = await this.restrictions.readActiveKind(
      scope,
      tenantId,
      requesterId,
    );
    if (restriction === 'BLOCKED')
      throw new BookingMutationRefused(
        'rule_violation',
        'requester_not_eligible',
      );
    if (restriction === 'FULL_PREPAYMENT')
      throw new BookingMutationRefused('rule_violation', 'deposit_required');
  }

  private async prepareMove(
    scope: TransactionScope,
    context: Context,
    target: CancellationTarget,
    claim: NonNullable<CancellationTarget['claim']>,
    action: Extract<ChangeAction, { kind: 'RESCHEDULE' }>,
  ) {
    const { customer, requestId } = context;
    const { tenantId } = customer;
    const serviceId = action.slot.serviceId.toLowerCase();
    // By WhatsApp a move keeps the service; changing it is cancel and book, or
    // personnel. The CRM path still allows it.
    if (serviceId !== target.serviceId)
      return refusal(requestId, 'rule_violation', 'service_change_not_allowed');
    const startAt = new Date(action.slot.startAt);
    const isSame = (resourceId: string) =>
      serviceId === target.serviceId &&
      resourceId === claim.resourceId &&
      startAt.getTime() === claim.startAt.getTime();
    const unchanged = {
      resourceId: claim.resourceId,
      serviceId,
      startAt: claim.startAt.toISOString(),
      endAt: claim.endAt.toISOString(),
      price: target.agreedPrice,
      noticeMinutes: target.noticeMinutes,
      depositRefundPolicy: target.depositRefundPolicy,
    };
    if (
      action.slot.resource.mode === 'SPECIFIC' &&
      isSame(action.slot.resource.resourceId.toLowerCase())
    )
      return { kind: 'ok' as const, noOp: true, destination: unchanged };

    const prepared = await this.claims.prepare(
      scope,
      { kind: 'whatsapp', ...customer, scope: context.scope },
      target.customerId,
      { serviceId, resource: action.slot.resource, startAt },
      {
        requireNoDeposit: true,
        replacing: { bookingId: target.id, claimId: claim.id },
      },
    );
    if (prepared.kind === 'refused') {
      if (prepared.reason === 'not_found')
        return refusal(requestId, 'not_found');
      return refusal(
        requestId,
        prepared.reason === 'slot_unavailable' ? 'conflict' : 'rule_violation',
        prepared.reason,
      );
    }
    if (isSame(prepared.resourceId))
      return { kind: 'ok' as const, noOp: true, destination: unchanged };

    // A deposit is never carried over or skipped: personnel handle it.
    if (Number(target.requiredDeposit) > 0 || target.depositException)
      return refusal(requestId, 'rule_violation', 'deposit_required');
    const restriction = await this.restrictions.readActiveKind(
      scope,
      tenantId,
      customer.requesterId,
    );
    if (restriction !== 'NONE')
      return refusal(
        requestId,
        'rule_violation',
        restriction === 'BLOCKED'
          ? 'requester_not_eligible'
          : 'deposit_required',
      );
    const { rescheduleLimit } = await this.policies.readBookedPair(scope, {
      tenantId,
      serviceId: target.serviceId,
      resourceId: claim.resourceId,
    });
    if (
      rescheduleLimit !== null &&
      (await this.moves.countMoves(scope, tenantId, target.id)) >=
        rescheduleLimit
    )
      return refusal(requestId, 'rule_violation', 'reschedule_limit_reached');
    return {
      kind: 'ok' as const,
      noOp: false,
      destination: {
        resourceId: prepared.resourceId,
        serviceId,
        startAt: prepared.startAt.toISOString(),
        endAt: prepared.endAt.toISOString(),
        price: prepared.terms.basePrice,
        noticeMinutes: prepared.terms.noticeSnapshot,
        depositRefundPolicy: prepared.terms.depositRefundPolicySnapshot,
      },
    };
  }

  /**
   * Runs a RES-04a command whose operation store first admits it in Messaging,
   * on the same transaction as its effects and its result.
   */
  private async admitted<T, N extends BookingChangeNotice>(
    command: ChangeCommand,
    context: Context,
    input: CancelInput,
    target: ConfirmationAction,
    signal: AbortSignal | undefined,
    run: (
      store: BookingChangeOperationStore<Context, RecordedOutcome<T, N>>,
      admitted: () => Admitted,
    ) => Promise<BookingChangeResult<T>>,
  ): Promise<BookingChangeResult<T>> {
    const { customer, requestId, batchId } = context;
    if (!batchId) return refusal(requestId, 'validation', 'invalid_arguments');
    let admission: Admitted | undefined;
    const admitted = () => {
      if (!admission) throw new Error('Booking change was not admitted');
      return admission;
    };
    const key = (operationId: string): BookingOperationKey => ({
      tenantId: customer.tenantId,
      requesterId: customer.requesterId,
      command,
      operationId,
    });
    const binding = (identity: BookingChangeIdentity) => ({
      admissionId: admitted().admissionId,
      inputFingerprint: identity.inputFingerprint,
    });
    const store: BookingChangeOperationStore<Context, RecordedOutcome<T, N>> = {
      reserve: async (scope, _context, identity) => {
        signal?.throwIfAborted();
        const attempt = await this.admissions.admitInScope(scope, {
          ...customer,
          ...identity,
          batchId,
          command,
          confirmation: { confirmationId: input.confirmationId },
          target,
          ...(input.lateAcceptanceId && {
            lateAcceptance: { lateAcceptanceId: input.lateAcceptanceId },
          }),
        });
        if (attempt.kind === 'refused')
          throw new AdmissionRefused(
            admissionRefusal(requestId, attempt.reason),
          );
        admission = attempt;
        const found = attempt.replayed
          ? await this.operations.lookupAdmitted(
              scope,
              key(identity.operationId),
              binding(identity),
              this.now(),
            )
          : await this.operations.reserveAdmitted(
              scope,
              key(identity.operationId),
              binding(identity),
              this.now(),
            );
        switch (found.kind) {
          case 'reserved':
          case 'retention_expired':
            return { kind: found.kind };
          case 'recorded':
            return {
              kind: 'recorded',
              inputFingerprint: found.inputFingerprint,
              outcome: {
                result: found.result as BookingChangeResult<T>,
                notice: null,
              },
            };
          case 'operation_id_conflict':
            throw new AdmissionRefused(
              refusal(requestId, 'conflict', 'operation_id_conflict').error,
            );
          default:
            return { kind: 'uncertain' };
        }
      },
      // The reservation is this transaction's own: nothing else committed.
      lookup: () => Promise.resolve({ kind: 'none' }),
      record: (scope, _context, identity, { result, notice }) => {
        const at = this.now();
        return this.operations.recordAdmitted(
          scope,
          key(identity.operationId),
          binding(identity),
          result,
          new Date(at.getTime() + this.retentionDays * 86_400_000),
          // A withdrawn HOLD or a no-op move announces nothing.
          notice && 'confirmedAt' in notice
            ? {
                bookingId: notice.bookingId,
                confirmedAt: new Date(notice.confirmedAt),
              }
            : undefined,
        );
      },
    };
    try {
      return await run(store, admitted);
    } catch (error) {
      if (!(error instanceof AdmissionRefused)) throw error;
      return { kind: 'refused', error: error.refusal };
    }
  }
}

interface RecordedOutcome<T, N> {
  readonly result: BookingChangeResult<T>;
  readonly notice: N | null;
}
