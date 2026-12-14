import {
  rescheduleResultSchema,
  type LateChangeNotice,
  type RescheduleBookingRequest,
  type RescheduleResult,
} from '@agendoxa/shared';
import type { BookingClaimPreparer } from '../../../modules/bookings/contracts/booking-claim-preparer.js';
import { BookingChangeError } from '../../../modules/bookings/contracts/booking-change-error.js';
import type {
  BookingReschedule,
  RescheduleBookingDetail,
} from '../../../modules/bookings/contracts/booking-reschedule.js';
import type { BookedPairPolicyReader } from '../../../modules/catalog/contracts/effective-booking-policy-reader.js';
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
  BookingChangeRefusal,
  ConversationalBookingChangesFacade,
} from '../../contracts/conversational-booking-changes.js';
import {
  BookingMutationRefused,
  recordBookingChange,
  type BookingChangeOperationStore,
} from './recorded-booking-change.js';

type OwnCommand = ConversationalBookingChangesFacade['rescheduleOwnBooking'];
type OwnContext = Parameters<OwnCommand>[0];
type OwnInput = Parameters<OwnCommand>[1];
type Identity = Parameters<OwnCommand>[2];
type OwnResult = Awaited<ReturnType<OwnCommand>>;
type OwnOutcome = {
  readonly result: OwnResult;
  readonly notice: BookingChangeNoticeFact | null;
};

export interface ConversationalReschedule extends BookingChangeOperationStore<
  OwnContext,
  OwnOutcome
> {
  verifyConfirmation(
    scope: TransactionScope,
    context: OwnContext,
    input: OwnInput,
    identity: Identity,
    terms: {
      readonly sourceClaimId: string;
      readonly lateChange: LateChangeNotice | null;
      readonly destination: RescheduleResult['previousSlot'] & {
        readonly serviceId: string;
        readonly price: string;
        readonly noticeMinutes: number;
        readonly depositRefundPolicy: LateChangeNotice['depositRefundPolicy'];
      };
    },
  ): Promise<
    { kind: 'verified'; lateAccepted: boolean } | { kind: 'invalid' | 'stale' }
  >;
}

type Actor =
  | { kind: 'crm'; context: TenantContext; input: RescheduleBookingRequest }
  | {
      kind: 'customer';
      context: OwnContext;
      input: OwnInput;
      identity: Identity;
      support: ConversationalReschedule;
    };

const stateChanged = () =>
  new BookingMutationRefused('conflict', 'state_changed');
const reschedulePermission = 'bookings.reschedule';

function slotRefusal(reason: string) {
  if (reason === 'not_found') return new BookingMutationRefused('not_found');
  if (reason === 'invalid_query')
    return new BookingMutationRefused('validation');
  if (reason === 'slot_unavailable')
    return new BookingMutationRefused('conflict', reason);
  return new BookingMutationRefused('rule_violation', reason);
}

export class RescheduleBooking {
  constructor(
    private readonly permissions: PermissionChecker,
    private readonly transactions: TransactionRunner,
    private readonly bookings: BookingReschedule,
    private readonly claims: BookingClaimPreparer,
    private readonly policies: BookedPairPolicyReader,
    private readonly detail: RescheduleBookingDetail,
    private readonly isAdmin: (
      scope: TransactionScope,
      context: TenantContext,
    ) => Promise<boolean>,
    private readonly clock: () => Date = () => new Date(),
  ) {}

  async executeCrm(
    context: TenantContext,
    bookingId: string,
    input: RescheduleBookingRequest,
  ): Promise<RescheduleResult> {
    await this.requireCrmReschedule(context);
    return this.transactions.runInTenant(context.tenantId, async (scope) => {
      await this.requireCrmRescheduleInScope(scope, context);
      return this.executeCrmInScope(scope, context, bookingId, input);
    });
  }

  requireCrmReschedule(context: TenantContext) {
    return this.permissions.require(context, reschedulePermission);
  }

  requireCrmRescheduleInScope(scope: TransactionScope, context: TenantContext) {
    return this.permissions.requireInScope(
      scope,
      context,
      reschedulePermission,
    );
  }

  async executeCrmInScope(
    scope: TransactionScope,
    context: TenantContext,
    bookingId: string,
    input: RescheduleBookingRequest,
  ): Promise<RescheduleResult> {
    if (input.adminException && !input.adminException.reason.trim()) {
      throw new BookingMutationRefused('validation');
    }
    try {
      const outcome = await this.move(scope, context.tenantId, bookingId, {
        kind: 'crm',
        context,
        input,
      });
      return outcome.result;
    } catch (error) {
      if (error instanceof BookingChangeError) throw slotRefusal(error.reason);
      throw error;
    }
  }

  forAgent(
    support: ConversationalReschedule,
  ): Pick<ConversationalBookingChangesFacade, 'rescheduleOwnBooking'> {
    return {
      rescheduleOwnBooking: async (context, input, identity) =>
        (await this.executeOwn(context, input, identity, support)).result,
    };
  }

  async executeOwn(
    context: OwnContext,
    input: OwnInput,
    identity: Identity,
    support: ConversationalReschedule,
  ): Promise<OwnOutcome> {
    const { tenantId } = context.customer;
    const refused = (error: BookingChangeRefusal): OwnOutcome => ({
      result: { kind: 'refused', error },
      notice: null,
    });
    try {
      return await this.transactions.runInTenant(tenantId, (scope) =>
        recordBookingChange(
          scope,
          context,
          identity,
          support,
          async () => {
            const { result, currency, movedAt } = await this.move(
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
            const { booking, noticeMinutes } = result.booking;
            const policy = `${noticeMinutes} minutes notice`;
            return {
              result: {
                kind: 'ok',
                value: {
                  booking: {
                    id: booking.id,
                    serviceName: booking.service.name,
                    resourceName: booking.resource.name,
                    startAt: booking.startAt,
                    endAt: booking.endAt,
                    status: 'CONFIRMED',
                    ...(booking.attendeeName && {
                      attendeeName: booking.attendeeName,
                    }),
                  },
                  terms: {
                    totalPrice: booking.agreedPrice,
                    currency,
                    requiredDeposit: booking.requiredDeposit ?? '0.00',
                    cancellationPolicy: policy,
                    reschedulePolicy: policy,
                  },
                  supplementalDeposit: null,
                },
              },
              notice: movedAt
                ? {
                    version: '1.0',
                    tenantId,
                    operationId: identity.operationId,
                    bookingId: input.bookingId,
                    operation: 'RESCHEDULE',
                    confirmedAt: movedAt.toISOString(),
                  }
                : null,
            };
          },
          refused,
        ),
      );
    } catch (error) {
      // The claim insert may have aborted PostgreSQL. Map it only after rolling back the move.
      if (!(error instanceof BookingChangeError)) throw error;
      const refusal = slotRefusal(error.reason);
      return refused({
        code: refusal.code,
        ...(refusal.reason && { reason: refusal.reason }),
        requestId: context.requestId,
      });
    }
  }

  private async move(
    scope: TransactionScope,
    tenantId: string,
    bookingId: string,
    actor: Actor,
  ): Promise<{
    result: RescheduleResult;
    currency: string;
    movedAt: Date | null;
  }> {
    const source = await this.bookings.lock(scope, tenantId, bookingId);
    if (!source) throw new BookingMutationRefused('not_found');
    const claim = source.claim;
    if (actor.kind === 'customer') {
      const resourceScope = actor.context.scope;
      if (
        source.customerId !==
          actor.context.customer.requesterId.toLowerCase() ||
        !claim ||
        (resourceScope.kind === 'RESTRICTED' &&
          !resourceScope.resourceIds.some(
            (id) => id.toLowerCase() === claim.resourceId,
          ))
      ) {
        throw new BookingMutationRefused('not_found');
      }
    }

    if (source.status !== 'CONFIRMED') throw stateChanged();
    if (claim?.status !== 'ACTIVE')
      throw new Error('A confirmed booking has no active claim');

    const now = this.clock();
    const cause = actor.kind === 'crm' ? actor.input.cause : 'CUSTOMER_REQUEST';
    const expected =
      actor.kind === 'crm' ? actor.input.expectedSourceSlot : undefined;
    if (
      (cause === 'CUSTOMER_REQUEST' && now >= claim.startAt) ||
      (expected &&
        (expected.resourceId.toLowerCase() !== claim.resourceId ||
          new Date(expected.startAt).getTime() !== claim.startAt.getTime()))
    ) {
      throw stateChanged();
    }

    const exception =
      actor.kind === 'crm' ? actor.input.adminException : undefined;
    if (
      actor.kind === 'crm' &&
      exception &&
      !(await this.isAdmin(scope, actor.context))
    ) {
      throw new BookingMutationRefused('forbidden', 'admin_only');
    }

    const request =
      actor.kind === 'crm'
        ? {
            serviceId: actor.input.serviceId ?? source.serviceId,
            resource: {
              mode: 'SPECIFIC' as const,
              resourceId: actor.input.resourceId ?? claim.resourceId,
            },
            startAt: actor.input.startAt,
          }
        : actor.input.slot;
    const serviceId = request.serviceId.toLowerCase();
    const startAt = new Date(request.startAt);
    const previousSlot = {
      resourceId: claim.resourceId,
      startAt: claim.startAt.toISOString(),
      endAt: claim.endAt.toISOString(),
    };
    const isSame = (resourceId: string) =>
      serviceId === source.serviceId &&
      resourceId === claim.resourceId &&
      startAt.getTime() === claim.startAt.getTime();

    const sameExplicit =
      request.resource.mode === 'SPECIFIC' &&
      isSame(request.resource.resourceId.toLowerCase());
    const destination = sameExplicit
      ? null
      : await this.claims.prepare(
          scope,
          actor.kind === 'crm'
            ? { kind: 'crm', context: actor.context }
            : {
                kind: 'whatsapp',
                ...actor.context.customer,
                scope: actor.context.scope,
              },
          source.customerId,
          { serviceId, resource: request.resource, startAt },
          {
            requireNoDeposit: true,
            replacing: { bookingId, claimId: claim.id },
          },
        );
    if (destination?.kind === 'refused') throw slotRefusal(destination.reason);
    const noOp = !destination || isSame(destination.resourceId);

    const late =
      !noOp &&
      cause === 'CUSTOMER_REQUEST' &&
      now.getTime() > claim.startAt.getTime() - source.noticeMinutes * 60_000;
    const lateChange = late
      ? {
          noticeMinutes: source.noticeMinutes,
          startAt: previousSlot.startAt,
          depositRefundPolicy: source.depositRefundPolicy,
        }
      : null;

    let limitReached = false;
    if (!noOp) {
      // A WhatsApp HOLD records `0.00`: only a positive amount is a deposit.
      if (Number(source.requiredDeposit) > 0 || source.depositException)
        throw slotRefusal('deposit_required');
      const { rescheduleLimit } = await this.policies.readBookedPair(scope, {
        tenantId,
        serviceId: source.serviceId,
        resourceId: claim.resourceId,
      });
      limitReached =
        rescheduleLimit !== null &&
        (await this.bookings.countMoves(scope, tenantId, bookingId)) >=
          rescheduleLimit;
      if (limitReached && !exception)
        throw slotRefusal('reschedule_limit_reached');
    }

    let accepted = false;
    if (actor.kind === 'crm') {
      accepted = actor.input.acceptLateConsequence === true;
    } else {
      const proof = await actor.support.verifyConfirmation(
        scope,
        actor.context,
        actor.input,
        actor.identity,
        {
          sourceClaimId: claim.id,
          lateChange,
          destination: {
            ...(noOp
              ? previousSlot
              : {
                  resourceId: destination.resourceId,
                  startAt: destination.startAt.toISOString(),
                  endAt: destination.endAt.toISOString(),
                }),
            serviceId,
            price: noOp ? source.agreedPrice : destination.terms.basePrice,
            noticeMinutes: noOp
              ? source.noticeMinutes
              : destination.terms.noticeSnapshot,
            depositRefundPolicy: noOp
              ? source.depositRefundPolicy
              : destination.terms.depositRefundPolicySnapshot,
          },
        },
      );
      if (proof.kind === 'stale') throw stateChanged();
      if (proof.kind !== 'verified')
        throw new BookingMutationRefused('conflict', 'confirmation_invalid');
      accepted =
        actor.input.lateAcceptanceId !== undefined && proof.lateAccepted;
    }
    if (lateChange && !accepted && !exception) {
      throw new BookingMutationRefused(
        'rule_violation',
        'late_change_requires_acceptance',
        lateChange,
      );
    }

    if (!noOp) {
      await this.bookings.stageMove(scope, {
        tenantId,
        bookingId,
        claimId: claim.id,
        serviceId,
        at: now,
        agreedPrice: destination.terms.basePrice,
        noticeMinutes: destination.terms.noticeSnapshot,
        depositRefundPolicy: destination.terms.depositRefundPolicySnapshot,
      });
      await destination.acquire(scope, bookingId);
      await this.bookings.appendMove(scope, {
        tenantId,
        bookingId,
        at: now,
        late,
        cause,
        memberId:
          actor.kind === 'crm' ? actor.context.actor.membershipId : null,
        ...(exception &&
          (late || limitReached) && {
            exception: { reason: exception.reason, late, limit: limitReached },
          }),
      });
    }

    const { booking, currency } = await this.detail.read(
      scope,
      tenantId,
      bookingId,
    );
    return {
      result: rescheduleResultSchema.parse({
        booking,
        previousSlot,
        lateChange: late,
        supplementalDeposit: null,
      }),
      currency,
      movedAt: noOp ? null : now,
    };
  }
}
