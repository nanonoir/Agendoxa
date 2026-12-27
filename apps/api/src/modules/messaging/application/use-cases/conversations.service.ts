// CRM conversations, history, and manual outbound sending service (MSG-06 #115,
// OPE-05, ADR-0003). Reuses MSG-05 `OutboundDispatchService` without duplicating
// two-phase transport submission, correlation, or uncertain-outcome recovery.

import { randomUUID } from 'node:crypto';
import { Logger } from '@nestjs/common';
import type {
  ConversationListQuery,
  ConversationPage,
  ConversationSummary,
  MessageDeliveryProjection,
  MessageListQuery,
  MessagePage,
  SendManualMessageRequest,
  SendManualMessageResponse,
} from '@agendoxa/shared';
import type {
  PermissionChecker,
  TenantContext,
} from '../../../../platform/context/tenant-context.js';
import {
  createScheduledAction,
  type SchedulerPort,
} from '../../../../platform/jobs/index.js';
import type { TransactionRunner } from '../../../../platform/transactions/transaction-runner.js';
import type { MessagingPresencePort } from '../ports/messaging-presence.port.js';
import type { MessagingAuditWriter } from '../ports/messaging-audit.port.js';
import type { ConversationsQueryRepository } from '../ports/conversations-query.repository.js';
import type {
  MessagingIntakeRepository,
  OutboundDispatchRecord,
} from '../ports/messaging-intake.repository.js';
import {
  ChannelConnectionStateError,
  ConversationNotFoundError,
  IdempotencyConflictError,
} from '../../domain/messaging-errors.js';
import { MESSAGING_PERMISSIONS } from './channel-connections.service.js';
import type { OutboundDispatchService } from './outbound-dispatch.service.js';

// The request sends at once; this job only finishes a send the process died
// with. `executeDispatch` claims the dispatch, so it cannot send twice.
const MANUAL_SEND_RECOVERY_DELAY_MS = 15_000;

function isJobsDisabledError(error: unknown): boolean {
  return error instanceof Error && error.message.includes('JOBS_ENABLED=false');
}

function toDeliveryProjection(
  dispatch: OutboundDispatchRecord,
): MessageDeliveryProjection {
  return {
    dispatchId: dispatch.id,
    status: dispatch.dispatchStatus,
    suppressionReason: dispatch.suppressionReason,
    rejectionCode: dispatch.rejectionCode,
    needsAttention: dispatch.needsAttention,
    deliveryContradiction: dispatch.deliveryContradiction,
    submittedAt: dispatch.submittedAt
      ? dispatch.submittedAt.toISOString()
      : null,
    lastStatusAt: dispatch.lastStatusAt
      ? dispatch.lastStatusAt.toISOString()
      : null,
  };
}

export class ConversationsService {
  private readonly logger = new Logger(ConversationsService.name);

  constructor(
    private readonly transactions: TransactionRunner,
    private readonly permissions: PermissionChecker,
    private readonly queries: ConversationsQueryRepository,
    private readonly intake: MessagingIntakeRepository,
    private readonly outbound: OutboundDispatchService,
    private readonly scheduler: SchedulerPort,
    private readonly audit: MessagingAuditWriter,
    private readonly presence: MessagingPresencePort | null = null,
    private readonly now: () => Date = () => new Date(),
  ) {}

  async listConversations(
    context: TenantContext,
    query: ConversationListQuery,
  ): Promise<ConversationPage> {
    await this.permissions.require(
      context,
      MESSAGING_PERMISSIONS.CONVERSATIONS_READ,
    );
    return this.transactions.runInTenant(context.tenantId, (scope) =>
      this.queries.listConversations(scope, context.tenantId, query),
    );
  }

  async getConversation(
    context: TenantContext,
    conversationId: string,
  ): Promise<ConversationSummary> {
    await this.permissions.require(
      context,
      MESSAGING_PERMISSIONS.CONVERSATIONS_READ,
    );
    const found = await this.transactions.runInTenant(
      context.tenantId,
      (scope) =>
        this.queries.getConversationById(
          scope,
          context.tenantId,
          conversationId,
        ),
    );
    if (!found) {
      throw new ConversationNotFoundError();
    }
    return found;
  }

  async listMessages(
    context: TenantContext,
    conversationId: string,
    query: MessageListQuery,
  ): Promise<MessagePage> {
    await this.permissions.require(
      context,
      MESSAGING_PERMISSIONS.CONVERSATIONS_READ,
    );
    const page = await this.transactions.runInTenant(
      context.tenantId,
      (scope) =>
        this.queries.listMessages(
          scope,
          context.tenantId,
          conversationId,
          query,
        ),
    );
    if (!page) {
      throw new ConversationNotFoundError();
    }
    return page;
  }

  /**
   * Sends a manual CRM reply on the conversation's originating connection
   * (never reroutes, ADR-0003). Enforces `Idempotency-Key`, allows sending
   * while AI is off or under takeover/ambiguity, and rejects PAUSED/RETIRED/
   * non-operational connections. Executes provider I/O outside transactions via
   * MSG-05 `OutboundDispatchService`.
   */
  async sendManualMessage(
    context: TenantContext,
    conversationId: string,
    input: SendManualMessageRequest,
    idempotencyKey: string,
  ): Promise<SendManualMessageResponse> {
    await this.permissions.require(
      context,
      MESSAGING_PERMISSIONS.CONVERSATIONS_REPLY,
    );

    const timestamp = this.now();

    const prepared = await this.transactions.runInTenant(
      context.tenantId,
      async (scope) => {
        const conversation = await this.intake.findConversationForUpdate(
          scope,
          context.tenantId,
          conversationId,
        );
        if (!conversation) {
          throw new ConversationNotFoundError();
        }

        // Idempotency-Key replay / body conflict check.
        const existingDispatch =
          await this.intake.findOutboundDispatchByIdempotencyKey(
            scope,
            context.tenantId,
            conversationId,
            idempotencyKey,
          );
        if (existingDispatch) {
          if (existingDispatch.body !== input.text) {
            throw new IdempotencyConflictError('idempotency_key_reused');
          }
          const existingMessage = existingDispatch.messageId
            ? await this.queries.getMessageItemById(
                scope,
                context.tenantId,
                existingDispatch.messageId,
              )
            : null;
          return {
            kind: 'replayed' as const,
            dispatch: existingDispatch,
            message: existingMessage,
          };
        }

        const conn = await this.intake.readConnectionRuntimeControl(
          scope,
          context.tenantId,
          conversation.connectionId,
        );
        if (!conn) {
          throw new ConversationNotFoundError();
        }
        if (conn.lifecycle === 'PAUSED') {
          throw new ChannelConnectionStateError('connection_paused');
        }
        if (conn.lifecycle === 'RETIRED') {
          throw new ChannelConnectionStateError('connection_retired');
        }
        if (conn.restricted) {
          throw new ChannelConnectionStateError('connection_restricted');
        }
        if (conn.status !== 'CONNECTED') {
          throw new ChannelConnectionStateError('connection_not_ready');
        }
        if (
          conn.newContactsCapped &&
          !(await this.intake.isReplyContactKnown(
            scope,
            context.tenantId,
            conversation.connectionId,
            conversation.externalIdentityId,
          ))
        ) {
          throw new ChannelConnectionStateError('new_contacts_capped');
        }

        const inserted = await this.intake.insertMessage(scope, {
          tenantId: context.tenantId,
          connectionId: conversation.connectionId,
          conversationId: conversation.id,
          direction: 'OUTBOUND',
          authorKind: 'HUMAN',
          technicalOrigin: 'crm_manual',
          authorshipEvidence: 'provider_confirmed_self_echo',
          authorMembershipId: context.actor.membershipId,
          contentKind: 'TEXT',
          body: input.text,
          receivedAt: timestamp,
          timelinessInstant: timestamp,
          timelinessBasis: 'RECEIVED_AT',
          occurredAt: timestamp,
          eligibleForAi: false,
        });
        const messageId =
          inserted.kind === 'stored' ? inserted.message.id : inserted.messageId;

        const dispatch = await this.intake.createOutboundDispatch(scope, {
          id: randomUUID(),
          tenantId: context.tenantId,
          connectionId: conversation.connectionId,
          conversationId: conversation.id,
          messageId,
          batchId: null,
          sourceKind: 'CRM_MANUAL',
          authorMembershipId: context.actor.membershipId,
          recipientExternalId: conversation.externalSenderId,
          body: input.text,
          attemptId: randomUUID(),
          correlationRef: randomUUID(),
          authorizationRevision: `rev-${conversation.controlRevision}`,
          idempotencyKey,
          now: timestamp,
        });

        try {
          await this.scheduler.enqueue(
            scope,
            createScheduledAction({
              tenantId: context.tenantId,
              kind: 'conversation.reply-dispatch.v1',
              targetId: dispatch.id,
              generation: dispatch.attemptId,
              dueAt: new Date(
                timestamp.getTime() + MANUAL_SEND_RECOVERY_DELAY_MS,
              ).toISOString(),
            }),
          );
        } catch (error) {
          if (!isJobsDisabledError(error)) {
            throw error;
          }
        }

        // Confirmed human reply from CRM: suppress any unbatched AI-eligible
        // customer messages so they are never swept after handback (ADR-0003).
        await this.intake.suppressUnbatchedEligibleMessages(scope, {
          tenantId: context.tenantId,
          conversationId: conversation.id,
        });

        // If not already INDEFINITE takeover, activate/extend timed handoff
        // with the connection's current preset (ADR-0003).
        if (conversation.handoffKind === 'INDEFINITE') {
          await this.intake.updateConversationState(
            scope,
            context.tenantId,
            conversation.id,
            {
              lastHumanReplyAt: timestamp,
              lastMessageAt: timestamp,
              now: timestamp,
            },
          );
        } else {
          const nextHandoffGen = conversation.handoffGeneration + 1;
          const expiresAt = new Date(
            timestamp.getTime() + conn.handoffPresetMinutes * 60_000,
          );
          let aiReturnJobId: string | null = null;
          try {
            if (conversation.aiReturnJobId) {
              await this.scheduler.cancel(scope, {
                tenantId: context.tenantId,
                kind: 'conversation.ai-return.v1',
                jobId: conversation.aiReturnJobId,
              });
            }
            const scheduled = await this.scheduler.enqueue(
              scope,
              createScheduledAction({
                tenantId: context.tenantId,
                kind: 'conversation.ai-return.v1',
                targetId: conversation.id,
                generation: String(nextHandoffGen),
                dueAt: expiresAt.toISOString(),
              }),
            );
            aiReturnJobId =
              scheduled.kind === 'scheduled' ? scheduled.jobId : null;
          } catch (error) {
            if (!isJobsDisabledError(error)) {
              throw error;
            }
            // When JOBS_ENABLED=false in isolated HTTP environments, no SQL ran
            // and persisted `handoffExpiresAt` remains authoritative.
          }

          await this.intake.updateConversationState(
            scope,
            context.tenantId,
            conversation.id,
            {
              controlMode: 'HUMAN',
              handoffKind: 'TIMED',
              handoffExpiresAt: expiresAt,
              handoffGeneration: nextHandoffGen,
              takenOverByMembershipId: context.actor.membershipId,
              lastHumanReplyAt: timestamp,
              controlRevision: conversation.controlRevision + 1,
              aiReturnJobId,
              lastMessageAt: timestamp,
              now: timestamp,
            },
          );

          if (conversation.controlMode !== 'HUMAN') {
            await this.audit.record(scope, {
              tenantId: context.tenantId,
              action: 'conversation.takeover',
              targetType: 'conversation',
              targetId: conversation.id,
              actorKind: 'MEMBER',
              actorMembershipId: context.actor.membershipId,
              metadata: { mode: 'TIMED', cause: 'manual_reply' },
              occurredAt: timestamp,
            });
          }
        }

        return {
          kind: 'created' as const,
          dispatch,
          messageId,
        };
      },
    );

    if (prepared.kind === 'replayed') {
      if (!prepared.message) {
        throw new ConversationNotFoundError();
      }
      // Any status past PENDING_SEND is returned as recorded and never sent
      // again. PENDING_SEND was admitted but never submitted: finish it now.
      if (prepared.dispatch.dispatchStatus !== 'PENDING_SEND') {
        return {
          message: prepared.message,
          dispatch: toDeliveryProjection(prepared.dispatch),
        };
      }
    }

    const messageId =
      prepared.kind === 'replayed' ? prepared.message!.id : prepared.messageId;

    // Delegate actual two-phase provider submission to MSG-05 OutboundDispatchService
    // strictly OUTSIDE any database transaction.
    const execResult = await this.outbound.executeDispatch(
      context.tenantId,
      prepared.dispatch.id,
    );

    const finalDispatch =
      execResult.kind === 'completed' || execResult.kind === 'suppressed'
        ? execResult.dispatch
        : prepared.dispatch;

    const hydratedMessage = await this.transactions.runInTenant(
      context.tenantId,
      (scope) =>
        this.queries.getMessageItemById(scope, context.tenantId, messageId),
    );
    if (!hydratedMessage) {
      throw new ConversationNotFoundError();
    }

    // Only once WhatsApp has the reply: nothing is marked read for a send
    // that failed, was suppressed or is still uncertain.
    if (
      ['ACCEPTED', 'DELIVERED', 'READ'].includes(finalDispatch.dispatchStatus)
    ) {
      this.markCustomerMessagesRead(context.tenantId, finalDispatch);
    }

    return {
      message: hydratedMessage,
      dispatch: toDeliveryProjection(finalDispatch),
    };
  }

  /**
   * Best-effort read receipt after a manual reply. Detached: it never delays,
   * retries or changes the send, and it logs no chat, message or error detail.
   */
  private markCustomerMessagesRead(
    tenantId: string,
    dispatch: OutboundDispatchRecord,
  ): void {
    const presence = this.presence;
    if (!presence) return;
    void (async () => {
      try {
        const target = await this.transactions.runInTenant(
          tenantId,
          async (scope) => {
            const connection = await this.intake.readConnectionRuntimeControl(
              scope,
              tenantId,
              dispatch.connectionId,
            );
            const providerMessageIds =
              await this.intake.listLatestInboundProviderMessageIds(
                scope,
                tenantId,
                dispatch.conversationId,
              );
            return connection &&
              !connection.restricted &&
              providerMessageIds.length > 0
              ? { connection, providerMessageIds }
              : null;
          },
        );
        if (!target) return;
        const result = await presence.markRead({
          tenantId,
          connectionId: dispatch.connectionId,
          providerInstanceKey: target.connection.providerInstanceKey,
          chatExternalId: dispatch.recipientExternalId,
          providerMessageIds: target.providerMessageIds,
        });
        if (result.kind !== 'failed') return;
        this.logPresenceFailure(tenantId, result.failure.code);
      } catch {
        this.logPresenceFailure(tenantId, 'unavailable');
      }
    })();
  }

  private logPresenceFailure(tenantId: string, failureCode: string): void {
    this.logger.warn({
      event: 'manual_reply_presence_failed',
      tenantId,
      signal: 'mark_read',
      failureCode,
    });
  }
}
