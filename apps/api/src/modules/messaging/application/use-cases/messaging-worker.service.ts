// Durable pg-boss worker handlers & restart reconciler for `messaging`
// (MSG-05 #114, MSG-07 #116, JOB-01 ADR-0005, CON-03 §§4.3, 5, 9).
//
// Registers during `onModuleInit` (before `PgBossWorkerService.onApplicationBootstrap`):
// - `conversation.group.v1`: 5-second quiet-window grouping -> `conversation.batch-ready.v1`.
// - `conversation.reply-dispatch.v1`: two-phase outbound reply send (retryLimit: 0).
// - `conversation.status-recovery.v1`: uncertain send reconciliation (retryLimit: 0).
// - `conversation.ai-return.v1`: timed handoff expiry return to AI.
// - `MessagingReconciliationRunner`: startup & periodic recovery after crashes/restarts.

import type { OnModuleInit } from '@nestjs/common';
import {
  createScheduledAction,
  EXTERNAL_SEND_NO_BLIND_RETRY_POLICY,
  SAFE_DB_RETRY_POLICY,
  type ReconciliationRunner,
  type ScheduledAction,
  type SchedulerPort,
} from '../../../../platform/jobs/index.js';
import type { PgBossWorkerService } from '../../../../platform/jobs/pg-boss-worker.service.js';
import type { TransactionRunner } from '../../../../platform/transactions/transaction-runner.js';
import type { MessagingAuditWriter } from '../ports/messaging-audit.port.js';
import type { MessagingIntakeRepository } from '../ports/messaging-intake.repository.js';
import { CONVERSATION_DEBOUNCE_WINDOW_MS } from './webhook-intake.service.js';
import type { OutboundDispatchService } from './outbound-dispatch.service.js';

const DEFAULT_BATCH_DEADLINE_MS = 30_000;
const STUCK_SUBMITTING_GRACE_MS = 30_000;

export class MessagingWorkerService
  implements OnModuleInit, ReconciliationRunner
{
  readonly name = 'messaging-durable-reconciler';

  constructor(
    private readonly worker: PgBossWorkerService | null,
    private readonly transactions: TransactionRunner,
    private readonly intake: MessagingIntakeRepository,
    private readonly scheduler: SchedulerPort,
    private readonly outbound: OutboundDispatchService,
    private readonly audit: MessagingAuditWriter,
    private readonly now: () => Date = () => new Date(),
  ) {}

  onModuleInit(): void {
    if (!this.worker) {
      return;
    }
    this.worker.registerHandler(
      'conversation.group.v1',
      (action) => this.handleConversationGroup(action),
      SAFE_DB_RETRY_POLICY,
    );
    this.worker.registerHandler(
      'conversation.reply-dispatch.v1',
      (action) => this.handleReplyDispatch(action),
      EXTERNAL_SEND_NO_BLIND_RETRY_POLICY,
    );
    this.worker.registerHandler(
      'conversation.status-recovery.v1',
      (action) => this.handleStatusRecovery(action),
      EXTERNAL_SEND_NO_BLIND_RETRY_POLICY,
    );
    this.worker.registerHandler(
      'conversation.ai-return.v1',
      (action) => this.handleAiReturn(action),
      SAFE_DB_RETRY_POLICY,
    );
    this.worker.registerReconciler(this);
  }

  /**
   * Fires after 5 seconds without new inbound messages.
   * Obsolete generations, paused/retired connections, or active handoffs are no-ops.
   */
  async handleConversationGroup(action: ScheduledAction): Promise<void> {
    const expectedGeneration = Number(action.generation);
    if (!Number.isInteger(expectedGeneration) || expectedGeneration <= 0) {
      return;
    }
    const now = this.now();

    await this.transactions.runInTenant(action.tenantId, async (scope) => {
      const conversation = await this.intake.findConversationForUpdate(
        scope,
        action.tenantId,
        action.targetId,
      );
      if (!conversation) {
        return;
      }

      // Obsolete debounce generation (newer message arrived within 5s window).
      if (conversation.inboundGeneration !== expectedGeneration) {
        return;
      }

      const conn = await this.intake.readConnectionRuntimeControl(
        scope,
        action.tenantId,
        conversation.connectionId,
      );
      if (!conn || conn.lifecycle !== 'ACTIVE' || !conn.aiEnabled) {
        return;
      }

      const tenantAi = await this.intake.readTenantAiState(
        scope,
        action.tenantId,
      );
      if (
        !tenantAi.aiEnabled ||
        (tenantAi.aiDisabledUntil &&
          tenantAi.aiDisabledUntil.getTime() > now.getTime())
      ) {
        return;
      }

      // Never start a batch during human handoff (ADR-0003).
      if (conversation.controlMode === 'HUMAN') {
        return;
      }

      const batch = await this.intake.createReadyBatchForGeneration(scope, {
        tenantId: action.tenantId,
        connectionId: conversation.connectionId,
        conversationId: conversation.id,
        expectedGeneration,
        controlRevision: `rev-${conversation.controlRevision}`,
        deadlineAt: new Date(now.getTime() + DEFAULT_BATCH_DEADLINE_MS),
        now,
      });

      if (!batch) {
        return;
      }

      await this.scheduler.enqueue(
        scope,
        createScheduledAction({
          tenantId: action.tenantId,
          kind: 'conversation.batch-ready.v1',
          targetId: batch.id,
          generation: String(expectedGeneration),
          dueAt: now.toISOString(),
        }),
      );
    });
  }

  async handleReplyDispatch(action: ScheduledAction): Promise<void> {
    await this.outbound.executeDispatch(action.tenantId, action.targetId);
  }

  async handleStatusRecovery(action: ScheduledAction): Promise<void> {
    await this.outbound.recoverUnknownDispatch(
      action.tenantId,
      action.targetId,
    );
  }

  /**
   * Timed human handoff expiration (`conversation.ai-return.v1`, ADR-0003).
   * Strictly rechecks `controlMode === 'HUMAN'`, `handoffKind === 'TIMED'`,
   * `handoffGeneration === expected`, and `now >= handoffExpiresAt`.
   * Never clears ambiguity suspension, never lifts indefinite takeover,
   * never overrides tenant/connection AI flags, and never replays handoff messages.
   */
  async handleAiReturn(action: ScheduledAction): Promise<void> {
    const expectedGeneration = Number(action.generation);
    if (!Number.isInteger(expectedGeneration) || expectedGeneration <= 0) {
      return;
    }
    const now = this.now();

    await this.transactions.runInTenant(action.tenantId, async (scope) => {
      const conversation = await this.intake.findConversationForUpdate(
        scope,
        action.tenantId,
        action.targetId,
      );
      if (!conversation) {
        return;
      }
      if (
        conversation.controlMode !== 'HUMAN' ||
        conversation.handoffKind !== 'TIMED' ||
        conversation.handoffGeneration !== expectedGeneration ||
        !conversation.handoffExpiresAt
      ) {
        return;
      }
      if (now.getTime() < conversation.handoffExpiresAt.getTime()) {
        return;
      }

      await this.intake.updateConversationState(
        scope,
        action.tenantId,
        conversation.id,
        {
          controlMode: 'AI',
          handoffKind: 'NONE',
          handoffExpiresAt: null,
          takenOverByMembershipId: null,
          aiReturnJobId: null,
          controlRevision: conversation.controlRevision + 1,
          now,
        },
      );

      await this.audit.record(scope, {
        tenantId: action.tenantId,
        action: 'conversation.handback',
        targetType: 'conversation',
        targetId: conversation.id,
        actorKind: 'SYSTEM',
        metadata: {
          cause: 'timed_handoff_expired',
          handoffGeneration: expectedGeneration,
          ambiguityPreserved: conversation.ambiguitySuspended,
        },
        occurredAt: now,
      });
    });
  }

  /**
   * Startup and periodic owner reconciliation (CON-03 §9):
   * recovers stuck SUBMITTING dispatches as UNKNOWN (never resending blindly),
   * re-enqueues due status recoveries, due timed handoff expiries, and due
   * ungrouped conversations inside validated tenant transactions.
   */
  async reconcileDue(): Promise<void> {
    const now = this.now();
    const stuckCutoff = new Date(now.getTime() - STUCK_SUBMITTING_GRACE_MS);

    const stuckDispatches =
      await this.intake.listStuckSubmittingDispatches(stuckCutoff);
    for (const target of stuckDispatches) {
      await this.transactions.runInTenant(target.tenantId, async (scope) => {
        const dispatch = await this.intake.findOutboundDispatchById(
          scope,
          target.tenantId,
          target.dispatchId,
        );
        if (!dispatch || dispatch.dispatchStatus !== 'SUBMITTING') {
          return;
        }
        await this.intake.recordSubmissionOutcome(scope, {
          tenantId: target.tenantId,
          dispatchId: dispatch.id,
          outcome: { kind: 'unknown', occurredAt: now },
          now,
        });
        await this.scheduler.enqueue(
          scope,
          createScheduledAction({
            tenantId: target.tenantId,
            kind: 'conversation.status-recovery.v1',
            targetId: dispatch.id,
            generation: `rec-${dispatch.attemptId}`,
            dueAt: now.toISOString(),
          }),
        );
      });
    }

    const unknownDispatches =
      await this.intake.listUnknownDispatchesForRecovery();
    for (const target of unknownDispatches) {
      await this.transactions.runInTenant(target.tenantId, async (scope) => {
        const dispatch = await this.intake.findOutboundDispatchById(
          scope,
          target.tenantId,
          target.dispatchId,
        );
        if (!dispatch || dispatch.dispatchStatus !== 'UNKNOWN') {
          return;
        }
        await this.scheduler.enqueue(
          scope,
          createScheduledAction({
            tenantId: target.tenantId,
            kind: 'conversation.status-recovery.v1',
            targetId: dispatch.id,
            generation: `rec-${dispatch.attemptId}`,
            dueAt: now.toISOString(),
          }),
        );
      });
    }

    const dueExpiries = await this.intake.listDueHandoffExpiries(now);
    for (const target of dueExpiries) {
      await this.transactions.runInTenant(target.tenantId, async (scope) => {
        await this.scheduler.enqueue(
          scope,
          createScheduledAction({
            tenantId: target.tenantId,
            kind: 'conversation.ai-return.v1',
            targetId: target.conversationId,
            generation: String(target.handoffGeneration),
            dueAt: target.dueAt.toISOString(),
          }),
        );
      });
    }

    const quietBefore = new Date(
      now.getTime() - CONVERSATION_DEBOUNCE_WINDOW_MS,
    );
    const dueGroups =
      await this.intake.listDueUngroupedConversations(quietBefore);
    for (const target of dueGroups) {
      await this.transactions.runInTenant(target.tenantId, async (scope) => {
        await this.scheduler.enqueue(
          scope,
          createScheduledAction({
            tenantId: target.tenantId,
            kind: 'conversation.group.v1',
            targetId: target.conversationId,
            generation: String(target.inboundGeneration),
            dueAt: target.dueAt.toISOString(),
          }),
        );
      });
    }
  }
}
