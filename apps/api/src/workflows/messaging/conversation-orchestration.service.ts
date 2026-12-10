// Cross-owner workflow coordinator connecting `messaging`'s durable
// `conversation.batch-ready.v1` queue to `agent`'s `ConversationRuntimePort`
// (LangGraph) and back to `OutboundDispatchService` / `HandoffControlsService`
// (MSG-05/07, ADR-0003, CON-01 MOD-DM-07, CON-03 §5).
//
// Invariants:
// - At most ONE live execution per conversation (`activeBatchId` lock).
// - LangGraph execution runs strictly OUTSIDE any database transaction.
// - Never kills a live graph on takeover; unsubmitted replies are permanently
//   suppressed at `OutboundDispatchService` TX1, and `escalateToHuman` routes
//   `handed_off` outcomes into indefinite CRM takeover.

import type { OnModuleInit } from '@nestjs/common';
import type {
  ConversationBatch,
  ConversationRuntimePort,
  RuntimeOutcome,
} from '../../modules/agent/conversation-runtime.js';
import type { MessagingIntakeRepository } from '../../modules/messaging/application/ports/messaging-intake.repository.js';
import type { HandoffControlsService } from '../../modules/messaging/application/use-cases/handoff-controls.service.js';
import type { OutboundDispatchService } from '../../modules/messaging/application/use-cases/outbound-dispatch.service.js';
import {
  SAFE_DB_RETRY_POLICY,
  type ScheduledAction,
} from '../../platform/jobs/index.js';
import type { PgBossWorkerService } from '../../platform/jobs/pg-boss-worker.service.js';
import type { TransactionRunner } from '../../platform/transactions/transaction-runner.js';

export const DRAFT_TEXT_RESOLVER = Symbol('DRAFT_TEXT_RESOLVER');

/** Resolves customer-safe reply text prepared by the runtime for `draftId`. */
export interface DraftTextResolver {
  resolveReplyText(input: {
    readonly tenantId: string;
    readonly batchId: string;
    readonly draftId: string;
  }): Promise<string | null> | string | null;
}

export class DefaultDraftTextResolver implements DraftTextResolver {
  resolveReplyText(input: {
    readonly tenantId: string;
    readonly batchId: string;
    readonly draftId: string;
  }): string {
    return `Respuesta automática preparada (${input.draftId.slice(0, 8)}).`;
  }
}

export class ConversationOrchestrationService implements OnModuleInit {
  constructor(
    private readonly worker: PgBossWorkerService | null,
    private readonly transactions: TransactionRunner,
    private readonly intake: MessagingIntakeRepository,
    private readonly runtime: ConversationRuntimePort,
    private readonly outbound: OutboundDispatchService,
    private readonly controls: HandoffControlsService,
    private readonly draftResolver: DraftTextResolver = new DefaultDraftTextResolver(),
    private readonly now: () => Date = () => new Date(),
  ) {}

  onModuleInit(): void {
    if (!this.worker) {
      return;
    }
    this.worker.registerHandler(
      'conversation.batch-ready.v1',
      async (action) => {
        await this.handleBatchReady(action);
      },
      SAFE_DB_RETRY_POLICY,
    );
  }

  async handleBatchReady(
    action: ScheduledAction,
  ): Promise<RuntimeOutcome | null> {
    const startNow = this.now();

    // TX1: Claim batch exclusively under tenant + conversation lock (max 1 live run).
    const claimed = await this.transactions.runInTenant(
      action.tenantId,
      async (scope) => {
        const batch = await this.intake.findBatchById(
          scope,
          action.tenantId,
          action.targetId,
        );
        if (!batch || batch.status !== 'READY') {
          return null;
        }

        const conversation = await this.intake.findConversationForUpdate(
          scope,
          action.tenantId,
          batch.conversationId,
        );
        if (!conversation) {
          return null;
        }

        // Enforce at most ONE active execution per conversation.
        if (
          conversation.activeBatchId !== null &&
          conversation.activeBatchId !== batch.id
        ) {
          return null;
        }

        const conn = await this.intake.readConnectionRuntimeControl(
          scope,
          action.tenantId,
          conversation.connectionId,
        );
        const tenantAi = await this.intake.readTenantAiState(
          scope,
          action.tenantId,
        );
        const tenantAiOn =
          tenantAi.aiEnabled &&
          (!tenantAi.aiDisabledUntil ||
            tenantAi.aiDisabledUntil.getTime() <= startNow.getTime());

        if (
          !conn ||
          conn.lifecycle !== 'ACTIVE' ||
          !conn.aiEnabled ||
          !tenantAiOn ||
          conversation.controlMode === 'HUMAN' ||
          !conversation.customerId
        ) {
          await this.intake.updateBatchStatus(
            scope,
            action.tenantId,
            batch.id,
            { status: 'SUPERSEDED', now: startNow },
          );
          return null;
        }

        const currentRev = `rev-${conversation.controlRevision}`;
        await this.intake.updateBatchStatus(scope, action.tenantId, batch.id, {
          status: 'RUNNING',
          now: startNow,
        });
        await this.intake.updateConversationState(
          scope,
          action.tenantId,
          conversation.id,
          { activeBatchId: batch.id, now: startNow },
        );

        const runtimeBatch: ConversationBatch = {
          version: 1,
          batchId: batch.id,
          messageIds: [...batch.messageIds],
          deadlineAt: batch.deadlineAt.toISOString(),
          context: {
            tenantId: batch.tenantId,
            connectionId: batch.connectionId,
            conversationId: batch.conversationId,
            requesterId: conversation.customerId,
            sourceMessageIds: [...batch.messageIds],
            controlRevision: currentRev,
          },
        };

        return {
          runtimeBatch,
          recipientExternalId: conversation.externalSenderId,
          authorizationRevision: currentRev,
        };
      },
    );

    if (!claimed) {
      return null;
    }

    // Run LangGraph strictly OUTSIDE any database transaction.
    let outcome: RuntimeOutcome;
    try {
      outcome = await this.runtime.runBatch(claimed.runtimeBatch);
    } catch {
      outcome = { kind: 'failed', failure: { code: 'unavailable' } };
    }

    const doneNow = this.now();

    // TX2: Release conversation execution lock and persist batch outcome.
    await this.transactions.runInTenant(action.tenantId, async (scope) => {
      const conversation = await this.intake.findConversationForUpdate(
        scope,
        action.tenantId,
        claimed.runtimeBatch.context.conversationId,
      );
      if (
        conversation &&
        conversation.activeBatchId === claimed.runtimeBatch.batchId
      ) {
        await this.intake.updateConversationState(
          scope,
          action.tenantId,
          conversation.id,
          { activeBatchId: null, now: doneNow },
        );
      }

      if (outcome.kind === 'reply_prepared') {
        const replyText = await this.draftResolver.resolveReplyText({
          tenantId: action.tenantId,
          batchId: claimed.runtimeBatch.batchId,
          draftId: outcome.draftId,
        });
        await this.intake.updateBatchStatus(
          scope,
          action.tenantId,
          claimed.runtimeBatch.batchId,
          {
            status: 'COMPLETED',
            draftId: outcome.draftId,
            draftText: replyText,
            now: doneNow,
          },
        );
      } else if (outcome.kind === 'handed_off') {
        await this.intake.updateBatchStatus(
          scope,
          action.tenantId,
          claimed.runtimeBatch.batchId,
          {
            status: 'HANDED_OFF',
            summaryId: outcome.summaryId,
            now: doneNow,
          },
        );
      } else if (outcome.kind === 'superseded') {
        await this.intake.updateBatchStatus(
          scope,
          action.tenantId,
          claimed.runtimeBatch.batchId,
          {
            status: 'SUPERSEDED',
            now: doneNow,
          },
        );
      } else {
        await this.intake.updateBatchStatus(
          scope,
          action.tenantId,
          claimed.runtimeBatch.batchId,
          {
            status: 'FAILED',
            failureCode: outcome.failure.code,
            now: doneNow,
          },
        );
      }
    });

    if (outcome.kind === 'reply_prepared') {
      const text = await this.draftResolver.resolveReplyText({
        tenantId: action.tenantId,
        batchId: claimed.runtimeBatch.batchId,
        draftId: outcome.draftId,
      });
      if (text && text.trim().length > 0) {
        // Enqueue outbound AI reply: TX1 of OutboundDispatchService will recheck
        // all 5 independent controls and PERMANENTLY SUPPRESS if takeover/ambiguity/
        // pause/AI-off happened while LangGraph was running!
        await this.outbound.enqueueAiReply({
          tenantId: action.tenantId,
          connectionId: claimed.runtimeBatch.context.connectionId,
          conversationId: claimed.runtimeBatch.context.conversationId,
          batchId: claimed.runtimeBatch.batchId,
          recipientExternalId: claimed.recipientExternalId,
          text: text.trim(),
          authorizationRevision: claimed.authorizationRevision,
        });
      }
    } else if (outcome.kind === 'handed_off') {
      await this.controls.escalateToHuman({
        tenantId: action.tenantId,
        connectionId: claimed.runtimeBatch.context.connectionId,
        conversationId: claimed.runtimeBatch.context.conversationId,
        reason: 'UNRESOLVED',
        summary: `Runtime solicitó derivación humana (summary ${outcome.summaryId}).`,
      });
    }

    return outcome;
  }
}
