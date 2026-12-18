// Conversational admission facade (AGT-02 Q3/Q4, INT-Q-03, INV-MSG-10).
// Runs on the caller's tenant transaction: the tenant guard is already held,
// the conversation lock (the one takeover takes) comes next, and the caller
// reserves its own operation result, and any booking lock, only afterwards.

import type { TransactionScope } from '../../../../platform/transactions/transaction-runner.js';
import type { ConfirmationVerificationRefusal } from '../../contracts/confirmation-reply.js';
import type {
  ConversationAdmission,
  ConversationAdmissionRefusal,
  ConversationAdmissionRequest,
} from '../../contracts/conversation-admission.js';
import type { ChannelConnectionRepository } from '../ports/channel-connection.repository.js';
import type { ConfirmationRepository } from '../ports/confirmation-reply.ports.js';
import type {
  ConversationAdmissionRecord,
  ConversationAdmissionRepository,
  NewConversationAdmission,
} from '../ports/conversation-admission.repository.js';
import type { MessagingIntakeRepository } from '../ports/messaging-intake.repository.js';
import {
  type ConversationConfirmationService,
  isSameAction,
} from './conversation-confirmation.service.js';
import type { HandoffControlsService } from './handoff-controls.service.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const OPERATION_FINGERPRINT = /^[a-f0-9]{64}$/;

function refused(reason: ConversationAdmissionRefusal): ConversationAdmission {
  return { kind: 'refused', reason };
}

function confirmationRefusal(
  reason: ConfirmationVerificationRefusal,
): ConversationAdmissionRefusal {
  switch (reason) {
    case 'late_acceptance_required':
    case 'requester_not_found':
      return reason;
    case 'challenge_consumed':
    case 'challenge_superseded':
    case 'challenge_changed':
    case 'challenge_expired':
      return 'confirmation_stale';
    default:
      return 'confirmation_invalid';
  }
}

function toAdmission(
  request: ConversationAdmissionRequest,
): NewConversationAdmission | null {
  const ids = {
    tenantId: request.tenantId.toLowerCase(),
    requesterId: request.requesterId.toLowerCase(),
    connectionId: request.connectionId.toLowerCase(),
    conversationId: request.conversationId.toLowerCase(),
    batchId: request.batchId.toLowerCase(),
    operationId: request.operationId.toLowerCase(),
  };
  const sourceMessageIds = [
    ...new Set(request.sourceMessageIds.map((id) => id.toLowerCase())),
  ].sort();
  const confirmationId =
    request.confirmation?.confirmationId.toLowerCase() ?? null;
  const { command, inputFingerprint, controlRevision } = request;
  if (
    sourceMessageIds.length === 0 ||
    ![...Object.values(ids), ...sourceMessageIds].every((id) =>
      UUID.test(id),
    ) ||
    (confirmationId !== null && !UUID.test(confirmationId)) ||
    // A hold takes no proof: a supplied one is a caller mistake.
    (command === 'createHold' &&
      (request.confirmation || request.lateAcceptance || request.target)) ||
    // Comparing a target with itself rejects a malformed one.
    (request.target &&
      (request.target.command !== command ||
        !isSameAction(request.target, request.target))) ||
    !OPERATION_FINGERPRINT.test(inputFingerprint)
  ) {
    return null;
  }
  return {
    ...ids,
    command,
    sourceMessageIds,
    controlRevision,
    inputFingerprint,
    confirmationId,
  };
}

/** The control revision is not identity: it is only checked on first admission. */
function isSameAdmission(
  stored: ConversationAdmissionRecord,
  requested: NewConversationAdmission,
): boolean {
  return (
    stored.requesterId === requested.requesterId &&
    stored.command === requested.command &&
    stored.confirmationId === requested.confirmationId &&
    stored.inputFingerprint === requested.inputFingerprint &&
    stored.connectionId === requested.connectionId &&
    stored.conversationId === requested.conversationId &&
    stored.batchId === requested.batchId &&
    stored.sourceMessageIds.join() === requested.sourceMessageIds.join()
  );
}

export class ConversationAdmissionService {
  constructor(
    private readonly controls: Pick<
      HandoffControlsService,
      'resolveConversationAuthorityInScope'
    >,
    private readonly connections: ChannelConnectionRepository,
    private readonly intake: MessagingIntakeRepository,
    private readonly admissions: ConversationAdmissionRepository,
    private readonly confirmations: Pick<
      ConversationConfirmationService,
      'verifyReplyInScope'
    >,
    private readonly proofs: Pick<
      ConfirmationRepository,
      'findById' | 'consume'
    >,
    private readonly now: () => Date = () => new Date(),
  ) {}

  /**
   * Admits a new mutation or recovers a stored one. It commits and rolls back
   * with the caller's transaction and never opens another.
   *
   * Recovery needs the same identity, not AI control or fresh proof: takeover,
   * a newer revision, a paused connection, disabled AI or an expired
   * confirmation do not strand an admitted command. A new admission needs
   * current authority, a running batch and, except for a hold, an affirmative
   * reply to a pending confirmation, consumed here. Ambiguity suspension alone
   * blocks neither (ADR-0003).
   */
  async admitInScope(
    scope: TransactionScope,
    request: ConversationAdmissionRequest,
  ): Promise<ConversationAdmission> {
    if (
      request.command !== 'createHold' &&
      (!request.confirmation || !request.target)
    ) {
      return refused('proof_required');
    }
    const admission = toAdmission(request);
    if (!admission) return refused('invalid_request');
    const { tenantId, connectionId, conversationId, requesterId } = admission;

    const conversation = await this.intake.findConversationForUpdate(
      scope,
      tenantId,
      conversationId,
    );
    if (
      !conversation ||
      conversation.connectionId !== connectionId ||
      conversation.customerId !== requesterId
    ) {
      return refused('requester_not_found');
    }

    const stored = await this.admissions.findByKey(scope, admission);
    if (stored) return this.recover(scope, request, admission, stored);

    const authority = await this.controls.resolveConversationAuthorityInScope(
      scope,
      admission,
    );
    if (authority.kind === 'denied') return refused(authority.reason);
    if (authority.kind !== 'authorized' || !authority.canAdmitNewMutations) {
      return refused('takeover_active');
    }

    const batch = await this.intake.findBatchById(
      scope,
      tenantId,
      admission.batchId,
    );
    if (
      !batch ||
      batch.connectionId !== connectionId ||
      batch.conversationId !== conversationId
    ) {
      return refused('invalid_source_messages');
    }
    if (
      batch.status !== 'RUNNING' ||
      batch.controlRevision !== admission.controlRevision
    ) {
      return refused('control_superseded');
    }
    // Under the conversation lock: a newer customer message makes this batch
    // stale, so nothing new is admitted from it (recoveries returned above).
    if (conversation.inboundGeneration !== batch.inboundGeneration) {
      return refused('control_superseded');
    }
    const batchMessageIds = new Set(batch.messageIds);
    if (
      !admission.sourceMessageIds.every((id) => batchMessageIds.has(id)) ||
      !(await this.admissions.areBatchCustomerMessages(scope, admission))
    ) {
      return refused('invalid_source_messages');
    }
    if (await this.admissions.hasIntent(scope, admission)) {
      return refused('intent_already_admitted');
    }

    if (admission.command === 'createHold') {
      const { admissionId } = await this.admissions.insert(scope, admission);
      return {
        kind: 'admitted',
        replayed: false,
        admissionId,
        scope: authority.scope,
      };
    }
    const confirmationId = admission.confirmationId!;
    const verification = await this.confirmations.verifyReplyInScope(scope, {
      tenantId,
      connectionId,
      conversationId,
      requesterId,
      batchId: admission.batchId,
      challengeId: confirmationId,
      command: admission.command,
      target: request.target!,
      sourceMessageIds: admission.sourceMessageIds,
      ...(request.currentTermsFingerprint !== undefined
        ? { currentTermsFingerprint: request.currentTermsFingerprint }
        : {}),
      ...(request.lateAcceptance
        ? { lateAcceptanceId: request.lateAcceptance.lateAcceptanceId }
        : {}),
    });
    if (verification.kind === 'refused') {
      return refused(confirmationRefusal(verification.reason));
    }
    const cited = request.confirmation?.sourceMessageIds;
    if (
      cited &&
      (cited.length === 0 ||
        new Set(cited.map((id) => id.toLowerCase())).size !==
          verification.replyMessageIds.length ||
        !cited.every((id) =>
          verification.replyMessageIds.includes(id.toLowerCase()),
        ))
    ) {
      return refused('confirmation_invalid');
    }
    const consumed = await this.proofs.consume(
      scope,
      { tenantId, confirmationId },
      {
        operationId: admission.operationId,
        messageId: verification.replyMessageId,
        at: this.now(),
      },
    );
    if (!consumed) return refused('confirmation_stale');

    const { admissionId } = await this.admissions.insert(scope, admission);
    return {
      kind: 'admitted',
      replayed: false,
      admissionId,
      confirmedTermsFingerprint: verification.termsFingerprint,
      lateAccepted: verification.lateAccepted,
      scope: authority.scope,
    };
  }

  /** Read-only recovery under the same conversation lock used for admission. */
  async findAdmissionInScope(
    scope: TransactionScope,
    input: Pick<
      ConversationAdmissionRequest,
      | 'tenantId'
      | 'connectionId'
      | 'conversationId'
      | 'requesterId'
      | 'operationId'
      | 'command'
    > &
      Partial<Pick<ConversationAdmissionRequest, 'inputFingerprint'>>,
  ) {
    const tenantId = input.tenantId.toLowerCase();
    const connectionId = input.connectionId.toLowerCase();
    const conversationId = input.conversationId.toLowerCase();
    const requesterId = input.requesterId.toLowerCase();
    const operationId = input.operationId.toLowerCase();
    if (
      ![tenantId, connectionId, conversationId, requesterId, operationId].every(
        (id) => UUID.test(id),
      )
    ) {
      return { kind: 'operation_id_conflict' } as const;
    }
    const conversation = await this.intake.findConversationForUpdate(
      scope,
      tenantId,
      conversationId,
    );
    if (
      !conversation ||
      conversation.connectionId !== connectionId ||
      conversation.customerId !== requesterId
    ) {
      return { kind: 'operation_id_conflict' } as const;
    }
    const connection = await this.connections.findById(
      scope,
      tenantId,
      connectionId,
    );
    if (!connection || connection.lifecycle === 'RETIRED') {
      return { kind: 'operation_id_conflict' } as const;
    }
    const admission = await this.admissions.findByKey(scope, {
      tenantId,
      operationId,
    });
    if (!admission) return { kind: 'none' } as const;
    if (
      admission.connectionId !== connectionId ||
      admission.conversationId !== conversationId ||
      admission.requesterId !== requesterId ||
      admission.command !== input.command ||
      (input.inputFingerprint !== undefined &&
        admission.inputFingerprint !== input.inputFingerprint)
    ) {
      return { kind: 'operation_id_conflict' } as const;
    }
    return {
      kind: 'admitted',
      admissionId: admission.admissionId,
      inputFingerprint: admission.inputFingerprint,
    } as const;
  }

  private async recover(
    scope: TransactionScope,
    request: ConversationAdmissionRequest,
    requested: NewConversationAdmission,
    stored: ConversationAdmissionRecord,
  ): Promise<ConversationAdmission> {
    if (!isSameAdmission(stored, requested)) {
      return refused('operation_id_conflict');
    }
    const { tenantId, connectionId } = requested;
    const confirmation = stored.confirmationId
      ? await this.proofs.findById(scope, {
          tenantId,
          confirmationId: stored.confirmationId,
        })
      : null;
    if (confirmation && !isSameAction(confirmation.action, request.target!)) {
      return refused('operation_id_conflict');
    }
    const lateAcceptanceId = request.lateAcceptance?.lateAcceptanceId;
    if (
      confirmation?.lateAcceptanceId &&
      lateAcceptanceId !== undefined &&
      lateAcceptanceId.toLowerCase() !== confirmation.lateAcceptanceId
    ) {
      return refused('operation_id_conflict');
    }
    const connection = await this.connections.findById(
      scope,
      tenantId,
      connectionId,
    );
    if (!connection) return refused('unauthorized_connection');
    if (connection.lifecycle === 'RETIRED') {
      return refused('connection_retired');
    }
    return {
      kind: 'admitted',
      replayed: true,
      admissionId: stored.admissionId,
      ...(confirmation
        ? {
            confirmedTermsFingerprint: confirmation.termsFingerprint,
            lateAccepted: confirmation.lateAcceptanceId !== null,
          }
        : {}),
      scope:
        connection.scope.kind === 'RESOURCES'
          ? { kind: 'RESTRICTED', resourceIds: connection.scope.resourceIds }
          : { kind: 'GENERAL' },
    };
  }
}
