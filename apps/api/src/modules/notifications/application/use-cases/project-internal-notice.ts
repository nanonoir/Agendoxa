import type {
  BookingOutcomeForNotice,
  InternalNoticeProjection,
  InternalNoticeProjector,
  InternalOperationNotice,
  NoticeIneligibilityReason,
  NoticePublicationFailure,
  SafeInternalNoticeProjection,
} from '../../contracts/internal-operation-notices.js';
import {
  evaluateNoticeEligibility,
  validateInternalOperationNotice,
} from '../../domain/notice-eligibility.js';
import type {
  InternalNoticeClock,
  InternalNoticeStore,
} from '../ports/internal-notice-store.js';

const systemClock: InternalNoticeClock = { now: () => new Date() };

/**
 * Projects committed automatic booking outcomes into recoverable internal CRM
 * notices deduplicated by `(tenantId, operationId)` (NOT-01 #117, INV-NOT-09).
 */
export class ProjectInternalNotice implements InternalNoticeProjector {
  constructor(
    private readonly store: InternalNoticeStore,
    private readonly clock: InternalNoticeClock = systemClock,
  ) {}

  async project(
    notice: InternalOperationNotice,
  ): Promise<InternalNoticeProjection> {
    const validated = validateInternalOperationNotice(notice);
    const recordedAt = this.clock.now().toISOString();
    const outcome = await this.store.upsert(validated, recordedAt);
    return outcome.kind === 'created'
      ? { kind: 'visible', noticeId: outcome.record.id }
      : { kind: 'already_visible', noticeId: outcome.record.id };
  }

  async projectFromBookingOutcome(
    outcome: BookingOutcomeForNotice,
  ): Promise<
    | InternalNoticeProjection
    | { readonly kind: 'skipped'; readonly reason: NoticeIneligibilityReason }
  > {
    const eligibility = evaluateNoticeEligibility(outcome);
    if (!eligibility.eligible) {
      return { kind: 'skipped', reason: eligibility.reason };
    }
    return this.project(eligibility.notice);
  }

  async tryProjectSafely(
    outcome: BookingOutcomeForNotice,
    onPublicationFailure?: (failure: NoticePublicationFailure) => void,
  ): Promise<SafeInternalNoticeProjection> {
    const eligibility = evaluateNoticeEligibility(outcome);
    if (!eligibility.eligible) {
      return { kind: 'skipped', reason: eligibility.reason };
    }
    try {
      return await this.project(eligibility.notice);
    } catch {
      onPublicationFailure?.({
        tenantId: eligibility.notice.tenantId,
        operationId: eligibility.notice.operationId,
      });
      return { kind: 'deferred_for_recovery' };
    }
  }
}
