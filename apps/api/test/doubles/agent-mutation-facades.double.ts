import { randomUUID } from 'node:crypto';
import {
  isResourceWithinScope,
  type AcquiredHold,
  type AuthorizedToolContext,
  type BookingMutationsPort,
  type BookingTerms,
  type CancelOwnBookingInput,
  type CancelOwnBookingOutput,
  type ConfirmHoldWithoutDepositInput,
  type ConfirmHoldWithoutDepositOutput,
  type CreateHoldInput,
  type CustomerActionPreparationPort,
  type CustomerBookingStatus,
  type CustomerToolPorts,
  type Instant,
  type Money,
  type MutatingToolName,
  type OperationAdmissionIdentity,
  type OperationContext,
  type OperationLookupResult,
  type OperationReconciliationResult,
  type OperationRecoveryPort,
  type PrepareCustomerActionInput,
  type PrepareCustomerActionOutput,
  type RefusalCode,
  type RescheduleOwnBookingInput,
  type RescheduleOwnBookingOutput,
  type ToolResult,
  type Uuid,
} from '../../src/modules/agent/tools/index.js';

export interface SimService {
  readonly tenantId: Uuid;
  readonly id: Uuid;
  readonly name: string;
  readonly durationMinutes: number;
  readonly price: Money;
  readonly requiredDeposit: Money;
  readonly compatibleResourceIds: readonly Uuid[];
  readonly active?: boolean;
}

export interface SimBooking {
  id: Uuid;
  tenantId: Uuid;
  requesterId: Uuid;
  serviceId: Uuid;
  serviceName: string;
  resourceId: Uuid;
  resourceName: string;
  startAt: Instant;
  endAt: Instant;
  attendeeName?: string;
  status: CustomerBookingStatus | 'CANCELLED';
  holdExpiresAt?: Instant;
  requiredDeposit: Money;
  price: Money;
  rescheduleCount: number;
  maxReschedules: number;
  lateNoticeMs: number;
}

interface ConfirmationRecord {
  readonly id: Uuid;
  readonly tenantId: Uuid;
  readonly requesterId: Uuid;
  readonly kind: 'CONFIRM_HOLD' | 'CANCEL' | 'RESCHEDULE';
  readonly bookingId: Uuid;
  readonly conditionsDigest: string;
  readonly expiresAtMs: number;
  readonly lateAcceptanceId?: Uuid;
  used: boolean;
}

type StoredOperation =
  | {
      readonly state: 'recorded';
      readonly inputFingerprint: string;
      readonly result: ToolResult<unknown>;
    }
  | {
      readonly state: 'uncertain';
      readonly inputFingerprint: string;
      readonly resolvedResult?: ToolResult<unknown>;
    }
  | { readonly state: 'retention_expired' };

const refuse = (
  requestId: Uuid,
  code: RefusalCode,
  reason?: string,
): ToolResult<never> => ({
  kind: 'refused',
  error: { code, ...(reason ? { reason } : {}), requestId },
});

const ok = <T>(value: T): ToolResult<T> => ({ kind: 'ok', value });

function depositInCents(amount: Money): bigint {
  const [whole, fraction = ''] = amount.split('.');
  return BigInt(`${whole}${fraction.padEnd(2, '0')}`);
}

/** Deterministic in-memory booking & D3A recovery double for I4–I7. */
export class FakeBookingMutationEnvironment {
  nowMs: number;
  readonly services = new Map<string, SimService>();
  readonly resourceNames = new Map<string, string>();
  readonly restrictions = new Map<string, 'BLOCKED' | 'FULL_PREPAYMENT'>();
  readonly bookings = new Map<string, SimBooking>();
  readonly occupiedSlots = new Set<string>();
  readonly confirmations = new Map<string, ConfirmationRecord>();
  readonly operations = new Map<string, StoredOperation>();
  effectCounts: Record<MutatingToolName, number> = {
    createHold: 0,
    confirmHoldWithoutDeposit: 0,
    cancelOwnBooking: 0,
    rescheduleOwnBooking: 0,
  };
  prepareCalls = 0;
  reconcileCalls = 0;

  constructor(initialNowIso: Instant) {
    this.nowMs = Date.parse(initialNowIso);
  }

  private opKey(t: Uuid, r: Uuid, tool: MutatingToolName, op: Uuid): string {
    return `${t.toLowerCase()}:${r.toLowerCase()}:${tool}:${op.toLowerCase()}`;
  }

  private slotKey(t: Uuid, res: Uuid, startAt: Instant): string {
    return `${t.toLowerCase()}:${res.toLowerCase()}:${startAt}`;
  }

  private customerKey(t: Uuid, r: Uuid): string {
    return `${t.toLowerCase()}:${r.toLowerCase()}`;
  }

  addService(service: SimService): void {
    this.services.set(
      `${service.tenantId.toLowerCase()}:${service.id.toLowerCase()}`,
      service,
    );
  }

  setResourceName(resourceId: Uuid, name: string): void {
    this.resourceNames.set(resourceId.toLowerCase(), name);
  }

  setRestriction(
    tenantId: Uuid,
    requesterId: Uuid,
    kind: 'BLOCKED' | 'FULL_PREPAYMENT' | null,
  ): void {
    const key = this.customerKey(tenantId, requesterId);
    if (kind === null) this.restrictions.delete(key);
    else this.restrictions.set(key, kind);
  }

  addBooking(booking: SimBooking): void {
    this.bookings.set(booking.id.toLowerCase(), { ...booking });
    if (booking.status !== 'CANCELLED') {
      this.occupiedSlots.add(
        this.slotKey(booking.tenantId, booking.resourceId, booking.startAt),
      );
    }
  }

  seedOperation(
    tenantId: Uuid,
    requesterId: Uuid,
    tool: MutatingToolName,
    opId: Uuid,
    entry: StoredOperation,
  ): void {
    this.operations.set(this.opKey(tenantId, requesterId, tool, opId), entry);
  }

  private conditionsDigest(b: SimBooking, target?: string): string {
    return JSON.stringify([
      b.status,
      b.serviceId.toLowerCase(),
      b.resourceId.toLowerCase(),
      b.startAt,
      b.price,
      b.requiredDeposit,
      target ?? null,
    ]);
  }

  private targetDigest(
    service: SimService,
    resourceId: Uuid,
    startAt: Instant,
  ): string {
    return JSON.stringify([
      service.id.toLowerCase(),
      resourceId.toLowerCase(),
      startAt,
      service.durationMinutes,
      service.price,
      service.requiredDeposit,
    ]);
  }

  private termsOf(price: Money, requiredDeposit: Money): BookingTerms {
    return {
      totalPrice: price,
      currency: 'ARS',
      requiredDeposit,
      cancellationPolicy: 'Aviso con 10 horas de anticipacion',
      reschedulePolicy: 'Hasta 2 reprogramaciones permitidas',
    };
  }

  private findOwnedBooking(
    ctx: AuthorizedToolContext,
    bookingId: Uuid,
  ): SimBooking | null {
    const b = this.bookings.get(bookingId.toLowerCase());
    if (!b) return null;
    if (
      b.tenantId.toLowerCase() !== ctx.customer.tenantId.toLowerCase() ||
      b.requesterId.toLowerCase() !== ctx.customer.requesterId.toLowerCase()
    ) {
      return null;
    }
    return isResourceWithinScope(ctx.scope, b.resourceId) ? b : null;
  }

  private isLate(booking: SimBooking): boolean {
    return Date.parse(booking.startAt) - this.nowMs < booking.lateNoticeMs;
  }

  private resolveTarget(
    ctx: AuthorizedToolContext,
    svc: SimService,
    sel: CreateHoldInput['slot']['resource'],
  ): { ok: true; resourceId: Uuid } | { ok: false; res: ToolResult<never> } {
    if (sel.mode === 'SPECIFIC') {
      if (!isResourceWithinScope(ctx.scope, sel.resourceId))
        return { ok: false, res: refuse(ctx.requestId, 'not_found') };
      const compat = svc.compatibleResourceIds.some(
        (id) => id.toLowerCase() === sel.resourceId.toLowerCase(),
      );
      return compat
        ? { ok: true, resourceId: sel.resourceId }
        : {
            ok: false,
            res: refuse(
              ctx.requestId,
              'rule_violation',
              'incompatible_resource',
            ),
          };
    }
    const found = svc.compatibleResourceIds.find((id) =>
      isResourceWithinScope(ctx.scope, id),
    );
    return found
      ? { ok: true, resourceId: found }
      : {
          ok: false,
          res: refuse(ctx.requestId, 'rule_violation', 'incompatible_resource'),
        };
  }

  private verifyConfirmation(
    ctx: AuthorizedToolContext,
    confirmationId: Uuid,
    kind: ConfirmationRecord['kind'],
    booking: SimBooking,
    targetDigest?: string,
  ):
    | { ok: true; record: ConfirmationRecord }
    | { ok: false; res: ToolResult<never> } {
    const rec = this.confirmations.get(confirmationId);
    if (
      !rec ||
      rec.tenantId.toLowerCase() !== ctx.customer.tenantId.toLowerCase() ||
      rec.requesterId.toLowerCase() !== ctx.customer.requesterId.toLowerCase()
    ) {
      return { ok: false, res: refuse(ctx.requestId, 'not_found') };
    }
    if (rec.used || rec.kind !== kind || rec.bookingId !== booking.id)
      return {
        ok: false,
        res: refuse(ctx.requestId, 'conflict', 'confirmation_invalid'),
      };
    if (rec.expiresAtMs <= this.nowMs)
      return {
        ok: false,
        res: refuse(ctx.requestId, 'conflict', 'confirmation_expired'),
      };
    if (rec.conditionsDigest !== this.conditionsDigest(booking, targetDigest))
      return {
        ok: false,
        res: refuse(ctx.requestId, 'conflict', 'state_changed'),
      };
    return { ok: true, record: rec };
  }

  private record<T>(
    ctx: AuthorizedToolContext,
    tool: MutatingToolName,
    id: OperationAdmissionIdentity,
    result: ToolResult<T>,
  ): ToolResult<T> {
    this.seedOperation(
      ctx.customer.tenantId,
      ctx.customer.requesterId,
      tool,
      id.operationId,
      { state: 'recorded', inputFingerprint: id.inputFingerprint, result },
    );
    return result;
  }

  private runPrepare(
    ctx: AuthorizedToolContext,
    input: PrepareCustomerActionInput,
  ): ToolResult<PrepareCustomerActionOutput> {
    this.prepareCalls += 1;
    const booking = this.findOwnedBooking(ctx, input.action.bookingId);
    if (!booking) return refuse(ctx.requestId, 'not_found');

    if (input.action.kind === 'CONFIRM_HOLD') {
      if (booking.status !== 'HOLD')
        return refuse(ctx.requestId, 'conflict', 'state_changed');
      if (booking.requiredDeposit !== '0.00')
        return refuse(ctx.requestId, 'rule_violation', 'deposit_required');
    }
    if (input.action.kind === 'CANCEL' && booking.status === 'CANCELLED') {
      return refuse(ctx.requestId, 'conflict', 'state_changed');
    }

    let targetDigest: string | undefined;
    if (input.action.kind === 'RESCHEDULE') {
      if (booking.status !== 'CONFIRMED')
        return refuse(ctx.requestId, 'conflict', 'state_changed');
      const svc = this.services.get(
        `${ctx.customer.tenantId.toLowerCase()}:${input.action.slot.serviceId.toLowerCase()}`,
      );
      if (!svc || svc.active === false)
        return refuse(ctx.requestId, 'rule_violation', 'inactive_service');
      const target = this.resolveTarget(ctx, svc, input.action.slot.resource);
      if (!target.ok) return target.res;
      targetDigest = this.targetDigest(
        svc,
        target.resourceId,
        input.action.slot.startAt,
      );
    }

    const late =
      (input.action.kind === 'CANCEL' || input.action.kind === 'RESCHEDULE') &&
      this.isLate(booking);
    const confirmationId = randomUUID();
    const lateAcceptanceId = late ? randomUUID() : undefined;
    this.confirmations.set(confirmationId, {
      id: confirmationId,
      tenantId: ctx.customer.tenantId,
      requesterId: ctx.customer.requesterId,
      kind: input.action.kind,
      bookingId: booking.id,
      conditionsDigest: this.conditionsDigest(booking, targetDigest),
      expiresAtMs: this.nowMs + 5 * 60_000,
      ...(lateAcceptanceId ? { lateAcceptanceId } : {}),
      used: false,
    });

    return ok({
      confirmationId,
      summary: `${input.action.kind} ${booking.serviceName} (${booking.startAt})`,
      ...(lateAcceptanceId
        ? {
            lateConsequence: {
              notice: 'Cambio fuera del plazo de aviso configurado.',
              acceptanceId: lateAcceptanceId,
            },
          }
        : {}),
      internalAuditTag: 'PREP-INTERNAL-SENTINEL',
    } as unknown as PrepareCustomerActionOutput);
  }

  private runCreateHold(
    ctx: AuthorizedToolContext,
    input: CreateHoldInput,
    identity: OperationAdmissionIdentity,
  ): ToolResult<AcquiredHold> {
    if (
      this.restrictions.has(
        this.customerKey(ctx.customer.tenantId, ctx.customer.requesterId),
      )
    ) {
      return refuse(ctx.requestId, 'rule_violation', 'requester_not_eligible');
    }
    const svc = this.services.get(
      `${ctx.customer.tenantId.toLowerCase()}:${input.slot.serviceId.toLowerCase()}`,
    );
    if (!svc || svc.active === false)
      return refuse(ctx.requestId, 'rule_violation', 'inactive_service');
    const target = this.resolveTarget(ctx, svc, input.slot.resource);
    if (!target.ok) return target.res;
    const slotKey = this.slotKey(
      ctx.customer.tenantId,
      target.resourceId,
      input.slot.startAt,
    );
    if (this.occupiedSlots.has(slotKey))
      return refuse(ctx.requestId, 'conflict', 'slot_unavailable');

    this.effectCounts.createHold += 1;
    const bookingId = randomUUID();
    const endAt = new Date(
      Date.parse(input.slot.startAt) + svc.durationMinutes * 60_000,
    ).toISOString();
    const holdExpiresAt = new Date(this.nowMs + 10 * 60_000).toISOString();
    const booking: SimBooking = {
      id: bookingId,
      tenantId: ctx.customer.tenantId,
      requesterId: ctx.customer.requesterId,
      serviceId: svc.id,
      serviceName: svc.name,
      resourceId: target.resourceId,
      resourceName:
        this.resourceNames.get(target.resourceId.toLowerCase()) ?? 'Recurso',
      startAt: input.slot.startAt,
      endAt,
      ...(input.attendeeName ? { attendeeName: input.attendeeName } : {}),
      status: 'HOLD',
      holdExpiresAt,
      requiredDeposit: svc.requiredDeposit,
      price: svc.price,
      rescheduleCount: 0,
      maxReschedules: 2,
      lateNoticeMs: 10 * 60 * 60_000,
    };
    this.addBooking(booking);

    const confirmationId = randomUUID();
    this.confirmations.set(confirmationId, {
      id: confirmationId,
      tenantId: booking.tenantId,
      requesterId: booking.requesterId,
      kind: 'CONFIRM_HOLD',
      bookingId: booking.id,
      conditionsDigest: this.conditionsDigest(booking),
      expiresAtMs: Date.parse(holdExpiresAt),
      used: false,
    });

    return this.record(
      ctx,
      'createHold',
      identity,
      ok({
        booking: {
          id: booking.id,
          serviceName: booking.serviceName,
          resourceName: booking.resourceName,
          startAt: booking.startAt,
          endAt: booking.endAt,
          ...(booking.attendeeName
            ? { attendeeName: booking.attendeeName }
            : {}),
          status: 'HOLD',
          internalRestrictionLabel: 'NEVER-EXPOSE',
        },
        terms: this.termsOf(svc.price, svc.requiredDeposit),
        holdExpiresAt,
        confirmationId,
        payment:
          svc.requiredDeposit === '0.00'
            ? { kind: 'NOT_REQUIRED' }
            : { kind: 'PERSONNEL_REQUIRED' },
      } as unknown as AcquiredHold),
    );
  }

  private runConfirmHold(
    ctx: AuthorizedToolContext,
    input: ConfirmHoldWithoutDepositInput,
    identity: OperationAdmissionIdentity,
  ): ToolResult<ConfirmHoldWithoutDepositOutput> {
    const booking = this.findOwnedBooking(ctx, input.bookingId);
    if (!booking) return refuse(ctx.requestId, 'not_found');
    if (booking.requiredDeposit !== '0.00')
      return refuse(ctx.requestId, 'rule_violation', 'deposit_required');
    if (
      booking.status !== 'HOLD' ||
      (booking.holdExpiresAt && Date.parse(booking.holdExpiresAt) <= this.nowMs)
    ) {
      return refuse(ctx.requestId, 'conflict', 'state_changed');
    }
    const conf = this.verifyConfirmation(
      ctx,
      input.confirmationId,
      'CONFIRM_HOLD',
      booking,
    );
    if (!conf.ok) return conf.res;

    this.effectCounts.confirmHoldWithoutDeposit += 1;
    conf.record.used = true;
    booking.status = 'CONFIRMED';
    return this.record(
      ctx,
      'confirmHoldWithoutDeposit',
      identity,
      ok({ bookingId: booking.id, status: 'CONFIRMED' }),
    );
  }

  private runCancel(
    ctx: AuthorizedToolContext,
    input: CancelOwnBookingInput,
    identity: OperationAdmissionIdentity,
  ): ToolResult<CancelOwnBookingOutput> {
    const booking = this.findOwnedBooking(ctx, input.bookingId);
    if (!booking) return refuse(ctx.requestId, 'not_found');
    if (booking.status === 'CANCELLED')
      return refuse(ctx.requestId, 'conflict', 'state_changed');
    const conf = this.verifyConfirmation(
      ctx,
      input.confirmationId,
      'CANCEL',
      booking,
    );
    if (!conf.ok) return conf.res;
    if (
      this.isLate(booking) &&
      (!conf.record.lateAcceptanceId ||
        input.lateAcceptanceId?.toLowerCase() !==
          conf.record.lateAcceptanceId.toLowerCase())
    ) {
      return refuse(
        ctx.requestId,
        'rule_violation',
        'late_change_requires_acceptance',
      );
    }

    this.effectCounts.cancelOwnBooking += 1;
    conf.record.used = true;
    this.occupiedSlots.delete(
      this.slotKey(booking.tenantId, booking.resourceId, booking.startAt),
    );
    booking.status = 'CANCELLED';
    return this.record(
      ctx,
      'cancelOwnBooking',
      identity,
      ok({
        bookingId: booking.id,
        status: 'CANCELLED',
        // A requirement signals personnel review, not evidence of a payment.
        financialHandling:
          depositInCents(booking.requiredDeposit) > 0n
            ? 'PERSONNEL_REQUIRED'
            : 'NONE',
      }),
    );
  }

  private runReschedule(
    ctx: AuthorizedToolContext,
    input: RescheduleOwnBookingInput,
    identity: OperationAdmissionIdentity,
  ): ToolResult<RescheduleOwnBookingOutput> {
    const booking = this.findOwnedBooking(ctx, input.bookingId);
    if (!booking) return refuse(ctx.requestId, 'not_found');
    if (booking.status !== 'CONFIRMED')
      return refuse(ctx.requestId, 'conflict', 'state_changed');
    if (booking.rescheduleCount >= booking.maxReschedules)
      return refuse(
        ctx.requestId,
        'rule_violation',
        'reschedule_limit_reached',
      );

    const svc = this.services.get(
      `${ctx.customer.tenantId.toLowerCase()}:${input.slot.serviceId.toLowerCase()}`,
    );
    if (!svc || svc.active === false)
      return refuse(ctx.requestId, 'rule_violation', 'inactive_service');
    const target = this.resolveTarget(ctx, svc, input.slot.resource);
    if (!target.ok) return target.res;

    const targetDigest = this.targetDigest(
      svc,
      target.resourceId,
      input.slot.startAt,
    );
    const conf = this.verifyConfirmation(
      ctx,
      input.confirmationId,
      'RESCHEDULE',
      booking,
      targetDigest,
    );
    if (!conf.ok) return conf.res;
    if (
      this.isLate(booking) &&
      (!conf.record.lateAcceptanceId ||
        input.lateAcceptanceId?.toLowerCase() !==
          conf.record.lateAcceptanceId.toLowerCase())
    ) {
      return refuse(
        ctx.requestId,
        'rule_violation',
        'late_change_requires_acceptance',
      );
    }
    const newSlotKey = this.slotKey(
      booking.tenantId,
      target.resourceId,
      input.slot.startAt,
    );
    if (this.occupiedSlots.has(newSlotKey))
      return refuse(ctx.requestId, 'conflict', 'slot_unavailable');
    // This double cannot represent a supplemental deposit or valid allocations.
    if (
      depositInCents(svc.requiredDeposit) >
      depositInCents(booking.requiredDeposit)
    )
      return refuse(ctx.requestId, 'external_dependency', 'tool_unavailable');

    this.effectCounts.rescheduleOwnBooking += 1;
    conf.record.used = true;
    this.occupiedSlots.delete(
      this.slotKey(booking.tenantId, booking.resourceId, booking.startAt),
    );
    this.occupiedSlots.add(newSlotKey);
    booking.serviceId = svc.id;
    booking.serviceName = svc.name;
    booking.resourceId = target.resourceId;
    booking.resourceName =
      this.resourceNames.get(target.resourceId.toLowerCase()) ?? 'Recurso';
    booking.startAt = input.slot.startAt;
    booking.endAt = new Date(
      Date.parse(input.slot.startAt) + svc.durationMinutes * 60_000,
    ).toISOString();
    booking.price = svc.price;
    booking.requiredDeposit = svc.requiredDeposit;
    booking.rescheduleCount += 1;

    return this.record(
      ctx,
      'rescheduleOwnBooking',
      identity,
      ok({
        booking: {
          id: booking.id,
          serviceName: booking.serviceName,
          resourceName: booking.resourceName,
          startAt: booking.startAt,
          endAt: booking.endAt,
          ...(booking.attendeeName
            ? { attendeeName: booking.attendeeName }
            : {}),
          status: 'CONFIRMED',
          staffInternalReason: 'RESCHEDULE-INTERNAL-SENTINEL',
        },
        terms: this.termsOf(svc.price, svc.requiredDeposit),
        supplementalDeposit: null,
      } as unknown as RescheduleOwnBookingOutput),
    );
  }

  readonly actionPreparation: CustomerActionPreparationPort = {
    prepareCustomerAction: (ctx, input) =>
      Promise.resolve(this.runPrepare(ctx, input)),
  };

  readonly bookingMutations: BookingMutationsPort = {
    createHold: (ctx, input, id) =>
      Promise.resolve(this.runCreateHold(ctx, input, id)),
    confirmHoldWithoutDeposit: (ctx, input, id) =>
      Promise.resolve(this.runConfirmHold(ctx, input, id)),
    cancelOwnBooking: (ctx, input, id) =>
      Promise.resolve(this.runCancel(ctx, input, id)),
    rescheduleOwnBooking: (ctx, input, id) =>
      Promise.resolve(this.runReschedule(ctx, input, id)),
  };

  readonly operationRecovery: OperationRecoveryPort = {
    lookup: (
      ctx: OperationContext,
      tool: MutatingToolName,
      opId: Uuid,
    ): Promise<OperationLookupResult> => {
      const entry = this.operations.get(
        this.opKey(ctx.customer.tenantId, ctx.customer.requesterId, tool, opId),
      );
      if (!entry) return Promise.resolve({ kind: 'none' });
      if (entry.state === 'retention_expired')
        return Promise.resolve({ kind: 'retention_expired' });
      if (entry.state === 'recorded')
        return Promise.resolve({
          kind: 'recorded',
          inputFingerprint: entry.inputFingerprint,
          result: entry.result,
        });
      return Promise.resolve({
        kind: 'uncertain',
        inputFingerprint: entry.inputFingerprint,
      });
    },
    reconcile: (
      ctx: OperationContext,
      tool: MutatingToolName,
      opId: Uuid,
    ): Promise<OperationReconciliationResult> => {
      this.reconcileCalls += 1;
      const entry = this.operations.get(
        this.opKey(ctx.customer.tenantId, ctx.customer.requesterId, tool, opId),
      );
      if (!entry || entry.state !== 'uncertain' || !entry.resolvedResult)
        return Promise.resolve({ kind: 'unresolved' });
      return Promise.resolve({
        kind: 'resolved',
        result: entry.resolvedResult,
      });
    },
  };

  asPorts(): Pick<
    CustomerToolPorts,
    'actionPreparation' | 'bookingMutations' | 'operationRecovery'
  > {
    return {
      actionPreparation: this.actionPreparation,
      bookingMutations: this.bookingMutations,
      operationRecovery: this.operationRecovery,
    };
  }
}
