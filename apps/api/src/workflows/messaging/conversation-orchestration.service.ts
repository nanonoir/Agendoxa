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

import { randomUUID } from 'node:crypto';
import type { OnModuleInit } from '@nestjs/common';
import type {
  ConversationBatch,
  ConversationRuntimePort,
  RuntimeOutcome,
} from '../../modules/agent/conversation-runtime.js';
import type { ArtifactProducer } from '../../modules/agent/runtime/conversation-graph.js';
import type { DraftToolOutcome } from '../../modules/agent/tools/index.js';
import type { MessagingIntakeRepository } from '../../modules/messaging/application/ports/messaging-intake.repository.js';
import type { HandoffControlsService } from '../../modules/messaging/application/use-cases/handoff-controls.service.js';
import type { OutboundDispatchService } from '../../modules/messaging/application/use-cases/outbound-dispatch.service.js';
import {
  createScheduledAction,
  SAFE_DB_RETRY_POLICY,
  type ScheduledAction,
  type SchedulerPort,
} from '../../platform/jobs/index.js';
import type { PgBossWorkerService } from '../../platform/jobs/pg-boss-worker.service.js';
import type { TransactionRunner } from '../../platform/transactions/transaction-runner.js';

export const DRAFT_TEXT_RESOLVER = Symbol('DRAFT_TEXT_RESOLVER');

const BUSY_CONVERSATION_RESCHEDULE_MS = 2_000;
const MAX_IN_MEMORY_ARTIFACTS = 1_000;

/** Resolves customer-safe reply text prepared by the runtime for `draftId`. */
export interface DraftTextResolver {
  resolveReplyText(input: {
    readonly tenantId: string;
    readonly batchId: string;
    readonly draftId: string;
  }): Promise<string | null> | string | null;
}

/**
 * Unified `ArtifactProducer` + `DraftTextResolver` pairing `GraphConversationRuntime`
 * draft/summary creation with `ConversationOrchestrationService` dispatch.
 * Stores customer-safe text bounded in memory; never stores credentials or raw PII.
 */
export class MessagingArtifactStore
  implements ArtifactProducer, DraftTextResolver
{
  private readonly drafts = new Map<string, string>();
  private readonly summaries = new Map<string, string>();

  prepareDraft(
    batch: ConversationBatch,
    toolOutcome: DraftToolOutcome | null,
  ): string {
    const draftId = randomUUID();
    const text =
      toolOutcome?.kind === 'ok'
        ? `Consulta procesada para ${toolOutcome.tool}.`
        : `Hola, recibimos tu mensaje (${batch.messageIds.length}). Un asistente te responderá a la brevedad.`;
    this.remember(this.drafts, draftId, text);
    return draftId;
  }

  prepareSummary(batch: ConversationBatch, cause: 'invalid_response'): string {
    const summaryId = randomUUID();
    this.remember(
      this.summaries,
      summaryId,
      `Derivación automática solicitada (${cause}) para lote ${batch.batchId}.`,
    );
    return summaryId;
  }

  resolveReplyText(input: {
    readonly tenantId: string;
    readonly batchId: string;
    readonly draftId: string;
  }): string | null {
    return (
      this.drafts.get(input.draftId) ??
      `Respuesta automática preparada (${input.draftId.slice(0, 8)}).`
    );
  }

  resolveSummaryText(summaryId: string): string {
    return (
      this.summaries.get(summaryId) ??
      `Runtime solicitó derivación humana (summary ${summaryId}).`
    );
  }

  private remember(map: Map<string, string>, key: string, value: string): void {
    if (map.size >= MAX_IN_MEMORY_ARTIFACTS) {
      const oldestKey = map.keys().next().value;
      if (oldestKey !== undefined) {
        map.delete(oldestKey);
      }
    }
    map.set(key, value);
  }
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
    private readonly scheduler: SchedulerPort,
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

        // Enforce at most ONE active execution per conversation without dropping
        // the colliding READY batch: reschedule briefly while the active run finishes.
        if (
          conversation.activeBatchId !== null &&
          conversation.activeBatchId !== batch.id
        ) {
          await this.scheduler.enqueue(
            scope,
            createScheduledAction({
              tenantId: action.tenantId,
              kind: 'conversation.batch-ready.v1',
              targetId: batch.id,
              generation: `defer-${startNow.getTime()}`,
              dueAt: new Date(
                startNow.getTime() + BUSY_CONVERSATION_RESCHEDULE_MS,
              ).toISOString(),
            }),
          );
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

    // Resolve draft text once outside TX2 before committing atomically.
    const resolvedReplyText =
      outcome.kind === 'reply_prepared'
        ? await this.draftResolver.resolveReplyText({
            tenantId: action.tenantId,
            batchId: claimed.runtimeBatch.batchId,
            draftId: outcome.draftId,
          })
        : null;

    const doneNow = this.now();

    // TX2: Atomically release conversation execution lock, persist batch outcome,
    // enqueue outbound AI reply or human escalation, and drain next READY batch.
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
        await this.intake.updateBatchStatus(
          scope,
          action.tenantId,
          claimed.runtimeBatch.batchId,
          {
            status: 'COMPLETED',
            draftId: outcome.draftId,
            draftText: resolvedReplyText,
            now: doneNow,
          },
        );
        if (resolvedReplyText && resolvedReplyText.trim().length > 0) {
          // Enqueue outbound AI reply atomically inside TX2; TX1 of
          // OutboundDispatchService will recheck all 5 independent controls and
          // PERMANENTLY SUPPRESS if takeover/ambiguity/pause/AI-off intervened.
          await this.outbound.enqueueAiReplyInScope(scope, {
            tenantId: action.tenantId,
            connectionId: claimed.runtimeBatch.context.connectionId,
            conversationId: claimed.runtimeBatch.context.conversationId,
            batchId: claimed.runtimeBatch.batchId,
            recipientExternalId: claimed.recipientExternalId,
            text: resolvedReplyText.trim(),
            authorizationRevision: claimed.authorizationRevision,
            now: doneNow,
          });
        }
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
        const summary =
          this.draftResolver instanceof MessagingArtifactStore
            ? this.draftResolver.resolveSummaryText(outcome.summaryId)
            : `Runtime solicitó derivación humana (summary ${outcome.summaryId}).`;
        await this.controls.escalateToHumanInScope(scope, {
          tenantId: action.tenantId,
          connectionId: claimed.runtimeBatch.context.connectionId,
          conversationId: claimed.runtimeBatch.context.conversationId,
          reason: 'UNRESOLVED',
          summary,
          now: doneNow,
        });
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

      // Immediately drain the oldest waiting READY batch for this conversation if any.
      const nextReady = await this.intake.findNextReadyBatchForConversation(
        scope,
        action.tenantId,
        claimed.runtimeBatch.context.conversationId,
      );
      if (nextReady) {
        await this.scheduler.enqueue(
          scope,
          createScheduledAction({
            tenantId: action.tenantId,
            kind: 'conversation.batch-ready.v1',
            targetId: nextReady.id,
            generation: `drain-${nextReady.inboundGeneration}`,
            dueAt: doneNow.toISOString(),
          }),
        );
      }
    });

    return outcome;
  }
}
