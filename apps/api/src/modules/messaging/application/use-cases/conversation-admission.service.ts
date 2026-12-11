// Conversational admission facade (AGT-02 Q3/Q4, INT-Q-03, INV-MSG-10).
// Runs on the caller's tenant transaction: the tenant guard is already held,
// the conversation lock (the one takeover takes) comes next, and the caller
// reserves its own operation result only afterwards. No composition uses it yet.

import type { TransactionScope } from '../../../../platform/transactions/transaction-runner.js';
import type {
  ConversationAdmission,
  ConversationAdmissionRefusal,
  ConversationAdmissionRequest,
} from '../../contracts/conversation-admission.js';
import type { ChannelConnectionRepository } from '../ports/channel-connection.repository.js';
import type {
  ConversationAdmissionRecord,
  ConversationAdmissionRepository,
} from '../ports/conversation-admission.repository.js';
import type { MessagingIntakeRepository } from '../ports/messaging-intake.repository.js';
import type { HandoffControlsService } from './handoff-controls.service.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const OPERATION_FINGERPRINT = /^[a-f0-9]{64}$/;

function refused(reason: ConversationAdmissionRefusal): ConversationAdmission {
  return { kind: 'refused', reason };
}

function toRecord(
  request: ConversationAdmissionRequest,
): ConversationAdmissionRecord | null {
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
  const { inputFingerprint, controlRevision } = request;
  if (
    sourceMessageIds.length === 0 ||
    ![...Object.values(ids), ...sourceMessageIds].every((id) =>
      UUID.test(id),
    ) ||
    !OPERATION_FINGERPRINT.test(inputFingerprint)
  ) {
    return null;
  }
  return {
    ...ids,
    command: 'createHold',
    sourceMessageIds,
    controlRevision,
    inputFingerprint,
  };
}

/** The control revision is not identity: it is only checked on first admission. */
function isSameAdmission(
  stored: ConversationAdmissionRecord,
  requested: ConversationAdmissionRecord,
): boolean {
  return (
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
  ) {}

  /**
   * Admits a new mutation or recovers a stored one. It commits and rolls back
   * with the caller's transaction and never opens another.
   *
   * Recovery needs the same identity, not AI control: takeover, a newer
   * revision, a paused connection or disabled AI do not strand an admitted
   * command. A new admission needs current authority and a running batch.
   * Ambiguity suspension alone blocks neither (ADR-0003).
   */
  async admitInScope(
    scope: TransactionScope,
    request: ConversationAdmissionRequest,
  ): Promise<ConversationAdmission> {
    if (request.command !== 'createHold') return refused('proof_required');
    const record = toRecord(request);
    if (!record) return refused('invalid_request');
    const { tenantId, connectionId, conversationId, requesterId } = record;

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

    const stored = await this.admissions.findByKey(scope, record);
    if (stored) {
      if (!isSameAdmission(stored, record)) {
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
        scope:
          connection.scope.kind === 'RESOURCES'
            ? {
                kind: 'RESTRICTED',
                resourceIds: connection.scope.resourceIds,
              }
            : { kind: 'GENERAL' },
      };
    }

    const authority = await this.controls.resolveConversationAuthorityInScope(
      scope,
      record,
    );
    if (authority.kind === 'denied') return refused(authority.reason);
    if (authority.kind !== 'authorized' || !authority.canAdmitNewMutations) {
      return refused('takeover_active');
    }

    const batch = await this.intake.findBatchById(
      scope,
      tenantId,
      record.batchId,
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
      batch.controlRevision !== record.controlRevision
    ) {
      return refused('control_superseded');
    }
    const batchMessageIds = new Set(batch.messageIds);
    if (
      !record.sourceMessageIds.every((id) => batchMessageIds.has(id)) ||
      !(await this.admissions.areBatchCustomerMessages(scope, record))
    ) {
      return refused('invalid_source_messages');
    }
    if (await this.admissions.hasIntent(scope, record)) {
      return refused('intent_already_admitted');
    }

    await this.admissions.insert(scope, record);
    return { kind: 'admitted', replayed: false, scope: authority.scope };
  }
}
