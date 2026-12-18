// Customer confirmation evidence (AGT-02 Q3, INT-Q-03). Every method runs on
// the caller's tenant transaction and takes the conversation lock first; none
// opens a transaction or locks a booking. Consumption belongs to admission.

import type { TransactionScope } from '../../../../platform/transactions/transaction-runner.js';
import type {
  BindConfirmationPresentationInput,
  ConfirmationAction,
  ConfirmationVerification,
  ConfirmationVerificationRequest,
  IssueConfirmationInput,
  VerifyOfferShownInput,
} from '../../contracts/confirmation-reply.js';
import type {
  ConfirmationChallengePort,
  ConfirmationEvidencePort,
  ConfirmationRecord,
  ConfirmationRepository,
  NewConfirmationRecord,
} from '../ports/confirmation-reply.ports.js';
import type { ConversationArtifactRepository } from '../ports/conversation-artifact.repository.js';
import type { MessagingIntakeRepository } from '../ports/messaging-intake.repository.js';
import { ConfirmationReplyService } from './confirmation-reply.service.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const SHA256 = /^[a-f0-9]{64}$/;
const SHOWN_STATUSES: ReadonlySet<string> = new Set([
  'ACCEPTED',
  'DELIVERED',
  'READ',
]);

function uuid(value: string): string | null {
  const lowered = value.toLowerCase();
  return UUID.test(lowered) ? lowered : null;
}

/** Fixed key order and lowercase IDs, so identical content compares equal. */
function canonicalAction(
  action: ConfirmationAction,
): ConfirmationAction | null {
  const bookingId = uuid(action.bookingId);
  if (!bookingId) return null;
  if (action.command !== 'rescheduleOwnBooking') {
    return action.command === 'confirmHoldWithoutDeposit' ||
      action.command === 'cancelOwnBooking'
      ? { command: action.command, bookingId }
      : null;
  }
  const { serviceId, resource, startAt } = action.slot;
  const service = uuid(serviceId);
  const resourceId =
    resource.mode === 'SPECIFIC' ? uuid(resource.resourceId) : null;
  if (
    !service ||
    (resource.mode === 'SPECIFIC' && !resourceId) ||
    Number.isNaN(Date.parse(startAt))
  ) {
    return null;
  }
  return {
    command: action.command,
    bookingId,
    slot: {
      serviceId: service,
      resource: resourceId ? { mode: 'SPECIFIC', resourceId } : { mode: 'ANY' },
      startAt,
    },
  };
}

/** IDs compare case-insensitively and slot starts as instants. */
export function isSameAction(
  left: ConfirmationAction,
  right: ConfirmationAction,
): boolean {
  const comparable = (action: ConfirmationAction) => {
    const canonical = canonicalAction(action);
    if (canonical?.command !== 'rescheduleOwnBooking') return canonical;
    const { slot } = canonical;
    return {
      ...canonical,
      slot: { ...slot, startAt: Date.parse(slot.startAt) },
    };
  };
  const expected = comparable(left);
  return (
    expected !== null &&
    JSON.stringify(expected) === JSON.stringify(comparable(right))
  );
}

function toRecord(input: IssueConfirmationInput): NewConfirmationRecord | null {
  const tenantId = uuid(input.tenantId);
  const confirmationId = uuid(input.confirmationId);
  const connectionId = uuid(input.connectionId);
  const conversationId = uuid(input.conversationId);
  const requesterId = uuid(input.requesterId);
  const batchId = uuid(input.batchId);
  const action = canonicalAction(input.action);
  const late = input.lateAcceptance;
  const lateAcceptanceId = late ? uuid(late.acceptanceId) : null;
  if (
    !tenantId ||
    !confirmationId ||
    !connectionId ||
    !conversationId ||
    !requesterId ||
    !batchId ||
    !action ||
    !SHA256.test(input.termsFingerprint) ||
    Number.isNaN(input.expiresAt.getTime()) ||
    (late && (!lateAcceptanceId || !late.notice.trim()))
  ) {
    return null;
  }
  return {
    tenantId,
    confirmationId,
    connectionId,
    conversationId,
    requesterId,
    batchId,
    action,
    termsFingerprint: input.termsFingerprint,
    expiresAt: input.expiresAt,
    lateAcceptanceId,
    lateNotice: late?.notice ?? null,
  };
}

function isSameContent(
  stored: ConfirmationRecord,
  requested: NewConfirmationRecord,
): boolean {
  return (
    stored.connectionId === requested.connectionId &&
    stored.conversationId === requested.conversationId &&
    stored.requesterId === requested.requesterId &&
    stored.batchId === requested.batchId &&
    stored.termsFingerprint === requested.termsFingerprint &&
    stored.expiresAt.getTime() === requested.expiresAt.getTime() &&
    stored.lateAcceptanceId === requested.lateAcceptanceId &&
    stored.lateNotice === requested.lateNotice &&
    JSON.stringify(canonicalAction(stored.action)) ===
      JSON.stringify(requested.action)
  );
}

export class ConversationConfirmationService {
  private readonly attribution: ConfirmationReplyService;

  constructor(
    private readonly intake: Pick<
      MessagingIntakeRepository,
      'findConversationForUpdate' | 'findBatchById' | 'findOutboundDispatchById'
    >,
    private readonly artifacts: Pick<
      ConversationArtifactRepository,
      'listForAttempt'
    >,
    private readonly confirmations: ConfirmationRepository &
      ConfirmationChallengePort,
    private readonly evidence: ConfirmationEvidencePort,
    private readonly now: () => Date = () => new Date(),
  ) {
    this.attribution = new ConfirmationReplyService(
      intake,
      evidence,
      confirmations,
      now,
    );
  }

  /**
   * Records what is about to be asked and supersedes every earlier unconsumed
   * confirmation of the conversation. Repeating the same content is a replay.
   */
  async issueInScope(
    scope: TransactionScope,
    input: IssueConfirmationInput,
  ): Promise<'issued' | 'replayed' | 'refused'> {
    const record = toRecord(input);
    if (!record) return 'refused';
    const { tenantId, conversationId } = record;

    const conversation = await this.intake.findConversationForUpdate(
      scope,
      tenantId,
      conversationId,
    );
    if (
      !conversation ||
      conversation.connectionId !== record.connectionId ||
      conversation.customerId !== record.requesterId
    ) {
      return 'refused';
    }
    const batch = await this.intake.findBatchById(
      scope,
      tenantId,
      record.batchId,
    );
    if (
      !batch ||
      batch.conversationId !== conversationId ||
      batch.connectionId !== record.connectionId
    ) {
      return 'refused';
    }

    const stored = await this.confirmations.findById(scope, record);
    if (stored) {
      return isSameContent(stored, record) ? 'replayed' : 'refused';
    }
    if (
      record.lateAcceptanceId &&
      (await this.confirmations.isLateAcceptanceUsed(scope, {
        tenantId,
        lateAcceptanceId: record.lateAcceptanceId,
      }))
    ) {
      return 'refused';
    }

    await this.confirmations.supersedePending(scope, record, this.now());
    await this.confirmations.insert(scope, record);
    return 'issued';
  }

  /** Ties a confirmation to the stored reply draft that asks for it, once. */
  async bindPresentationInScope(
    scope: TransactionScope,
    input: BindConfirmationPresentationInput,
  ): Promise<boolean> {
    const tenantId = input.tenantId.toLowerCase();
    const conversationId = input.conversationId.toLowerCase();
    const batchId = input.batchId.toLowerCase();
    const confirmationId = input.confirmationId.toLowerCase();
    const artifactId = input.artifactId.toLowerCase();
    const { presentedText } = input;
    if (
      ![tenantId, conversationId, batchId, confirmationId, artifactId].every(
        (id) => UUID.test(id),
      )
    ) {
      return false;
    }

    const conversation = await this.intake.findConversationForUpdate(
      scope,
      tenantId,
      conversationId,
    );
    if (!conversation) return false;
    const key = { tenantId, confirmationId };
    const record = await this.confirmations.findById(scope, key);
    if (
      !record ||
      record.conversationId !== conversationId ||
      record.batchId !== batchId
    ) {
      return false;
    }
    if (record.artifactId) {
      return (
        record.artifactId === artifactId &&
        record.presentedText === presentedText
      );
    }
    // The dispatched body is trimmed; it must stay identical to this text.
    if (
      record.supersededAt ||
      presentedText !== presentedText.trim() ||
      (record.lateNotice && !presentedText.includes(record.lateNotice)) ||
      (await this.replyDraft(scope, tenantId, batchId, artifactId)) !==
        presentedText
    ) {
      return false;
    }
    await this.confirmations.bindPresentation(scope, key, {
      artifactId,
      presentedText,
    });
    return true;
  }

  /**
   * Binds the dispatch that carries the batch's presented confirmation. Without
   * one, or when the body differs, nothing is bound and no reply can ever be
   * attributed to it.
   */
  async bindDispatchInScope(
    scope: TransactionScope,
    input: {
      readonly tenantId: string;
      readonly conversationId: string;
      readonly batchId: string;
      readonly dispatchId: string;
    },
  ): Promise<void> {
    const tenantId = input.tenantId.toLowerCase();
    const conversationId = input.conversationId.toLowerCase();
    const batchId = input.batchId.toLowerCase();
    const conversation = await this.intake.findConversationForUpdate(
      scope,
      tenantId,
      conversationId,
    );
    if (!conversation) return;
    const record = await this.confirmations.findUndispatched(scope, {
      tenantId,
      conversationId,
      batchId,
    });
    if (!record) return;
    const dispatch = await this.intake.findOutboundDispatchById(
      scope,
      tenantId,
      input.dispatchId,
    );
    if (
      !dispatch ||
      dispatch.conversationId !== conversationId ||
      dispatch.connectionId !== record.connectionId ||
      dispatch.batchId !== batchId ||
      dispatch.sourceKind !== 'AI_REPLY' ||
      dispatch.body !== record.presentedText
    ) {
      return;
    }
    await this.confirmations.bindDispatch(scope, record, dispatch.id);
  }

  /** Read-only: the batch presents a confirmation still awaiting dispatch. */
  async hasUndispatchedInScope(
    scope: TransactionScope,
    input: {
      readonly tenantId: string;
      readonly conversationId: string;
      readonly batchId: string;
    },
  ): Promise<boolean> {
    const record = await this.confirmations.findUndispatched(scope, {
      tenantId: input.tenantId.toLowerCase(),
      conversationId: input.conversationId.toLowerCase(),
      batchId: input.batchId.toLowerCase(),
    });
    return Boolean(record);
  }

  /** For a declined or changed intention. */
  async supersedePendingInScope(
    scope: TransactionScope,
    input: { readonly tenantId: string; readonly conversationId: string },
  ): Promise<void> {
    const key = {
      tenantId: input.tenantId.toLowerCase(),
      conversationId: input.conversationId.toLowerCase(),
    };
    const conversation = await this.intake.findConversationForUpdate(
      scope,
      key.tenantId,
      key.conversationId,
    );
    if (!conversation) return;
    await this.confirmations.supersedePending(scope, key, this.now());
  }

  /**
   * Read-only: the complete batch is attributable, about the given target if
   * any and exactly the cited sources. Whether it accepts is the agent's
   * proposal, not read here. A late consequence must name the same acceptance.
   */
  async verifyReplyInScope(
    scope: TransactionScope,
    request: ConfirmationVerificationRequest,
  ): Promise<ConfirmationVerification> {
    const attribution = await this.attribution.attributeInScope(scope, request);
    if (attribution.kind === 'refused') return attribution;
    if (request.target && !isSameAction(attribution.action, request.target)) {
      return { kind: 'refused', reason: 'action_mismatch' };
    }

    // Acceptance binds the complete batch, never a subset of it.
    if (request.sourceMessageIds) {
      const cited = new Set(
        request.sourceMessageIds.map((id) => id.toLowerCase()),
      );
      if (
        cited.size !== attribution.replyMessageIds.length ||
        !attribution.replyMessageIds.every((id) => cited.has(id))
      ) {
        return { kind: 'refused', reason: 'invalid_batch' };
      }
    }

    const tenantId = request.tenantId.toLowerCase();
    const record = await this.confirmations.findById(scope, {
      tenantId,
      confirmationId: attribution.challengeId,
    });
    if (!record) return { kind: 'refused', reason: 'challenge_not_found' };
    if (
      record.lateAcceptanceId &&
      request.lateAcceptanceId?.toLowerCase() !== record.lateAcceptanceId
    ) {
      return { kind: 'refused', reason: 'late_acceptance_required' };
    }
    return {
      kind: 'verified',
      replyMessageId: attribution.replyMessageId,
      replyMessageIds: attribution.replyMessageIds,
      termsFingerprint: attribution.termsFingerprint,
      lateAccepted: record.lateAcceptanceId !== null,
      action: attribution.action,
    };
  }

  /**
   * True when an offer of an earlier batch reached the customer before anything
   * of the current batch arrived.
   */
  async verifyOfferShownInScope(
    scope: TransactionScope,
    input: VerifyOfferShownInput,
  ): Promise<boolean> {
    const ids = {
      tenantId: input.tenantId.toLowerCase(),
      connectionId: input.connectionId.toLowerCase(),
      conversationId: input.conversationId.toLowerCase(),
      requesterId: input.requesterId.toLowerCase(),
      currentBatchId: input.currentBatchId.toLowerCase(),
      offerBatchId: input.offerBatchId.toLowerCase(),
      artifactId: input.artifactId.toLowerCase(),
    };
    if (!Object.values(ids).every((id) => UUID.test(id))) return false;
    const { tenantId, connectionId, conversationId } = ids;

    const conversation = await this.intake.findConversationForUpdate(
      scope,
      tenantId,
      conversationId,
    );
    if (
      !conversation ||
      conversation.connectionId !== connectionId ||
      conversation.customerId !== ids.requesterId
    ) {
      return false;
    }
    const current = await this.intake.findBatchById(
      scope,
      tenantId,
      ids.currentBatchId,
    );
    const offer = await this.intake.findBatchById(
      scope,
      tenantId,
      ids.offerBatchId,
    );
    if (
      !current ||
      !offer ||
      current.conversationId !== conversationId ||
      offer.conversationId !== conversationId ||
      !(offer.inboundGeneration < current.inboundGeneration)
    ) {
      return false;
    }

    const content = await this.replyDraft(
      scope,
      tenantId,
      offer.id,
      ids.artifactId,
    );
    if (content === null) return false;

    const messages = await this.evidence.listBatchMessages(scope, {
      tenantId,
      conversationId,
      batchId: current.id,
    });
    const loaded = new Set(messages.map((message) => message.id));
    if (
      current.messageIds.length === 0 ||
      !current.messageIds.every((id) => loaded.has(id))
    ) {
      return false;
    }

    const dispatches = await this.evidence.listBatchReplyDispatches(scope, {
      tenantId,
      conversationId,
      batchId: offer.id,
    });
    return dispatches.some(
      (dispatch) =>
        dispatch.connectionId === connectionId &&
        dispatch.sourceKind === 'AI_REPLY' &&
        dispatch.body === content &&
        SHOWN_STATUSES.has(dispatch.dispatchStatus) &&
        !dispatch.deliveryContradiction &&
        dispatch.submittedAt !== null &&
        messages.every(
          (message) => dispatch.submittedAt!.getTime() < +message.receivedAt,
        ),
    );
  }

  private async replyDraft(
    scope: TransactionScope,
    tenantId: string,
    batchId: string,
    artifactId: string,
  ): Promise<string | null> {
    const batch = await this.intake.findBatchById(scope, tenantId, batchId);
    if (!batch) return null;
    const artifacts = await this.artifacts.listForAttempt(scope, {
      tenantId,
      conversationId: batch.conversationId,
      batchId: batch.id,
      controlRevision: batch.controlRevision,
    });
    return (
      artifacts.find(
        (artifact) =>
          artifact.id === artifactId && artifact.kind === 'REPLY_DRAFT',
      )?.content ?? null
    );
  }
}
