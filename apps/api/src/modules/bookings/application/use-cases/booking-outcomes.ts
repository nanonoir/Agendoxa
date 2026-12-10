import {
  correctOutcomeRequestSchema,
  type CorrectOutcomeRequest,
  type RecordOutcomeRequest,
} from '@agendoxa/shared';
import type {
  PermissionChecker,
  TenantContext,
} from '../../../../platform/context/tenant-context.js';
import type { TransactionRunner } from '../../../../platform/transactions/transaction-runner.js';
import type { BookingOutcomeRepository } from '../ports/booking-outcome-repository.js';

const noShowGraceMs = 15 * 60_000;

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
    { outcome }: RecordOutcomeRequest,
  ) {
    await this.permissions.require(context, 'bookings.record_outcome');
    await this.apply(context, bookingId, outcome, null);
  }

  async correctOutcome(
    context: TenantContext,
    bookingId: string,
    { outcome, reason }: CorrectOutcomeRequest,
  ) {
    await this.permissions.require(context, 'bookings.correct_outcome');
    if (!correctOutcomeRequestSchema.shape.reason.safeParse(reason).success) {
      throw new BookingOutcomeRefused('invalid_reason');
    }
    await this.apply(context, bookingId, outcome, reason);
  }

  private apply(
    context: TenantContext,
    bookingId: string,
    outcome: RecordOutcomeRequest['outcome'],
    reason: string | null,
  ) {
    const { tenantId, actor } = context;
    return this.transactions.runInTenant(tenantId, async (scope) => {
      await this.permissions.requireInScope(
        scope,
        context,
        reason === null
          ? 'bookings.record_outcome'
          : 'bookings.correct_outcome',
      );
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
        throw new Error(
          'Eligible outcome requires the scheduled booking claim',
        );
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
    });
  }
}
