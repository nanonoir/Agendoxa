import {
  correctOutcomeRequestSchema,
  type CorrectOutcomeRequest,
  type RecordOutcomeRequest,
} from '@agendoxa/shared';
import type {
  PermissionChecker,
  TenantContext,
} from '../../../../platform/context/tenant-context.js';
import type {
  TransactionRunner,
  TransactionScope,
} from '../../../../platform/transactions/transaction-runner.js';
import type { BookingOutcomeRepository } from '../ports/booking-outcome-repository.js';

const noShowGraceMs = 15 * 60_000;
export const recordOutcomePermission = 'bookings.record_outcome';
export const correctOutcomePermission = 'bookings.correct_outcome';
type OutcomePermission =
  typeof recordOutcomePermission | typeof correctOutcomePermission;

export class BookingOutcomeRefused extends Error {
  constructor(
    readonly reason:
      | 'not_found'
      | 'state_changed'
      | 'too_early_for_outcome'
      | 'invalid_reason',
  ) {
    super(reason);
  }
}

export class BookingOutcomes {
  constructor(
    private readonly permissions: PermissionChecker,
    private readonly transactions: TransactionRunner,
    private readonly repository: BookingOutcomeRepository,
    private readonly clock: () => Date = () => new Date(),
  ) {}

  async recordOutcome(
    context: TenantContext,
    bookingId: string,
    input: RecordOutcomeRequest,
  ) {
    await this.require(context, recordOutcomePermission);
    await this.transactions.runInTenant(context.tenantId, async (scope) => {
      await this.requireInScope(scope, context, recordOutcomePermission);
      await this.recordOutcomeInScope(scope, context, bookingId, input);
    });
  }

  async correctOutcome(
    context: TenantContext,
    bookingId: string,
    input: CorrectOutcomeRequest,
  ) {
    await this.require(context, correctOutcomePermission);
    await this.transactions.runInTenant(context.tenantId, async (scope) => {
      await this.requireInScope(scope, context, correctOutcomePermission);
      await this.correctOutcomeInScope(scope, context, bookingId, input);
    });
  }

  require(context: TenantContext, permission: OutcomePermission) {
    return this.permissions.require(context, permission);
  }

  requireInScope(
    scope: TransactionScope,
    context: TenantContext,
    permission: OutcomePermission,
  ) {
    return this.permissions.requireInScope(scope, context, permission);
  }

  recordOutcomeInScope(
    scope: TransactionScope,
    context: TenantContext,
    bookingId: string,
    { outcome }: RecordOutcomeRequest,
  ) {
    return this.apply(scope, context, bookingId, outcome, null);
  }

  async correctOutcomeInScope(
    scope: TransactionScope,
    context: TenantContext,
    bookingId: string,
    { outcome, reason }: CorrectOutcomeRequest,
  ) {
    if (!correctOutcomeRequestSchema.shape.reason.safeParse(reason).success) {
      throw new BookingOutcomeRefused('invalid_reason');
    }
    await this.apply(scope, context, bookingId, outcome, reason);
  }

  private async apply(
    scope: TransactionScope,
    context: TenantContext,
    bookingId: string,
    outcome: RecordOutcomeRequest['outcome'],
    reason: string | null,
  ) {
    const { tenantId, actor } = context;
    const current = await this.repository.lock(scope, tenantId, bookingId);
    if (!current) throw new BookingOutcomeRefused('not_found');

    const { status, claim } = current;
    const fromStatus =
      reason === null
        ? 'CONFIRMED'
        : outcome === 'COMPLETED'
          ? 'NO_SHOW'
          : 'COMPLETED';
    if (status !== fromStatus) {
      throw new BookingOutcomeRefused('state_changed');
    }
    if (!claim || (status === 'CONFIRMED' && claim.status !== 'ACTIVE')) {
      throw new Error('Eligible outcome requires the scheduled booking claim');
    }

    const now = this.clock();
    const earliest =
      claim.startAt.getTime() + (outcome === 'NO_SHOW' ? noShowGraceMs : 0);
    if (now.getTime() < earliest)
      throw new BookingOutcomeRefused('too_early_for_outcome');

    await this.repository.save(scope, {
      tenantId,
      bookingId,
      fromStatus: status,
      outcome,
      memberId: actor.membershipId,
      now,
      reason,
      claimToReplace: status === 'CONFIRMED' ? claim.id : null,
    });
  }
}
