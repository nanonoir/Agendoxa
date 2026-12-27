// Durable pg-boss worker handlers & restart reconciler for `messaging`
// (MSG-05 #114, MSG-07 #116, JOB-01 ADR-0005, CON-03 §§4.3, 5, 9).
//
// Registers during `onModuleInit` (before `PgBossWorkerService.onApplicationBootstrap`):
// - `conversation.group.v1`: 5-second quiet-window grouping -> `conversation.batch-ready.v1`.
// - `conversation.reply-dispatch.v1`: two-phase outbound reply send (retryLimit: 0).
// - `conversation.status-recovery.v1`: uncertain send reconciliation (retryLimit: 0).
// - `conversation.ai-return.v1`: timed handoff expiry return to AI.
// - `MessagingReconciliationRunner`: startup & periodic recovery after crashes/restarts.

import { Logger, type OnModuleInit } from '@nestjs/common';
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
import type { ChannelConnectionRepository } from '../ports/channel-connection.repository.js';
import type { MessagingAuditWriter } from '../ports/messaging-audit.port.js';
import type { MessagingIntakeRepository } from '../ports/messaging-intake.repository.js';
import type { MessagingSessionLifecyclePort } from '../ports/messaging-session-lifecycle.port.js';
import {
  observationInput,
  type ConnectionObservationService,
} from './connection-observation.service.js';
import { CONVERSATION_DEBOUNCE_WINDOW_MS } from './webhook-intake.service.js';
import type { OutboundDispatchService } from './outbound-dispatch.service.js';
import type { ReplyPacingService } from './reply-pacing.service.js';
import type { SendPacingService } from './send-pacing.service.js';

const CONNECTION_OBSERVATION_LIMIT = 200;
const CONNECTION_OBSERVATION_CONCURRENCY = 4;
const CONNECTION_OBSERVATION_TIMEOUT_MS = 10_000;
const STUCK_SUBMITTING_GRACE_MS = 30_000;
const UNKNOWN_RECOVERY_COOLDOWN_MS = 30_000;
const STALE_RUNNING_BATCH_MS = 120_000;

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
    /**
     * Restriction reconciliation (BR-CH-08–13). All three are required for it
     * to run; without a provider session port it is skipped, never inferred.
     */
    private readonly sessionLifecycle: MessagingSessionLifecyclePort | null = null,
    private readonly connections: ChannelConnectionRepository | null = null,
    private readonly observations: ConnectionObservationService | null = null,
    /** Reply queue of paced numbers; without it grouping creates the batch. */
    private readonly pacing: ReplyPacingService | null = null,
    private readonly sendPacing: SendPacingService | null = null,
  ) {}

  private readonly logger = new Logger(MessagingWorkerService.name);

  /** The startup pass verifies every connection once; later passes do not. */
  private startupObserved = false;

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
      const tenantAi = await this.intake.readTenantAiState(
        scope,
        action.tenantId,
      );
      const tenantAiOn =
        tenantAi.aiEnabled &&
        (!tenantAi.aiDisabledUntil ||
          tenantAi.aiDisabledUntil.getTime() <= now.getTime());

      // Without a queue a provider restriction retains eligible inbound
      // unbatched: nothing is created or suppressed here and the reducer holds
      // the backlog for human attention at release. A paced number lets it
      // wait in the queue instead (BR-CH-09, BR-AGT-13).
      if (!this.pacing && conn?.restricted && conn.lifecycle === 'ACTIVE') {
        return;
      }

      // Never start a batch when connection is paused/retired, AI is disabled,
      // or human takeover is active; permanently suppress unbatched messages so
      // they are never swept after a future handback/re-enable (ADR-0003).
      if (
        !conn ||
        conn.lifecycle !== 'ACTIVE' ||
        !conn.aiEnabled ||
        !tenantAiOn ||
        conversation.controlMode === 'HUMAN'
      ) {
        await this.intake.suppressUnbatchedEligibleMessages(scope, {
          tenantId: action.tenantId,
          conversationId: conversation.id,
        });
        return;
      }

      if (this.pacing) {
        // The grouping instant keeps customer order, whatever the fetch order.
        const dueAt = new Date(action.dueAt);
        await this.pacing.enqueueWaitInScope(
          scope,
          conversation,
          dueAt < now ? dueAt : now,
        );
        return;
      }

      const batch = await this.intake.createReadyBatchForGeneration(scope, {
        tenantId: action.tenantId,
        connectionId: conversation.connectionId,
        conversationId: conversation.id,
        expectedGeneration,
        controlRevision: `rev-${conversation.controlRevision}`,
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
    await this.outbound.executeDispatch(
      action.tenantId,
      action.targetId,
      action.generation,
    );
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

    const unknownCooldownBefore = new Date(
      now.getTime() - UNKNOWN_RECOVERY_COOLDOWN_MS,
    );
    const unknownDispatches =
      await this.intake.listUnknownDispatchesForRecovery(unknownCooldownBefore);
    for (const target of unknownDispatches) {
      await this.transactions.runInTenant(target.tenantId, async (scope) => {
        const dispatch = await this.intake.findOutboundDispatchById(
          scope,
          target.tenantId,
          target.dispatchId,
        );
        if (
          !dispatch ||
          dispatch.dispatchStatus !== 'UNKNOWN' ||
          dispatch.updatedAt.getTime() > unknownCooldownBefore.getTime()
        ) {
          return;
        }
        await this.scheduler.enqueue(
          scope,
          createScheduledAction({
            tenantId: target.tenantId,
            kind: 'conversation.status-recovery.v1',
            targetId: dispatch.id,
            generation: `rec-${dispatch.attemptId}-${Math.floor(now.getTime() / UNKNOWN_RECOVERY_COOLDOWN_MS)}`,
            dueAt: now.toISOString(),
          }),
        );
      });
    }

    // Recover crashed `RUNNING` batches so `conversations.activeBatchId` never wedges.
    const staleBatchCutoff = new Date(now.getTime() - STALE_RUNNING_BATCH_MS);
    const staleBatches =
      await this.intake.listStaleRunningBatches(staleBatchCutoff);
    for (const target of staleBatches) {
      await this.transactions.runInTenant(target.tenantId, async (scope) => {
        const conversation = await this.intake.findConversationForUpdate(
          scope,
          target.tenantId,
          target.conversationId,
        );
        const batch = await this.intake.findBatchById(
          scope,
          target.tenantId,
          target.batchId,
        );
        if (
          !conversation ||
          batch?.status !== 'RUNNING' ||
          batch.claimId !== target.claimId
        ) {
          return;
        }
        if (conversation.activeBatchId === batch.id) {
          await this.intake.updateConversationState(
            scope,
            target.tenantId,
            conversation.id,
            { activeBatchId: null, now },
          );
        }
        const revisionMatches =
          batch.controlRevision === `rev-${conversation.controlRevision}`;
        await this.intake.updateBatchStatus(scope, target.tenantId, batch.id, {
          status: revisionMatches ? 'READY' : 'SUPERSEDED',
          now,
        });
        if (!revisionMatches) {
          // The conversation is free again. Last: it takes the pacing lock.
          await this.pacing?.wakeInScope(scope, {
            tenantId: target.tenantId,
            connectionId: conversation.connectionId,
          });
          return;
        }
        await this.scheduler.enqueue(
          scope,
          createScheduledAction({
            tenantId: target.tenantId,
            kind: 'conversation.batch-ready.v1',
            targetId: batch.id,
            generation: `recover-${now.getTime()}`,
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
    const dueGroups = await this.intake.listDueUngroupedConversations(
      quietBefore,
      undefined,
      {
        paced: this.pacing !== null,
      },
    );
    for (const target of dueGroups) {
      // A paced wait is restored directly: the finished grouping job of the
      // same generation would deduplicate a new one away.
      if (this.pacing) {
        await this.handleConversationGroup(
          createScheduledAction({
            tenantId: target.tenantId,
            kind: 'conversation.group.v1',
            targetId: target.conversationId,
            generation: String(target.inboundGeneration),
            dueAt: target.dueAt.toISOString(),
          }),
        );
        continue;
      }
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

    await this.pacing?.reconcileDue();
    await this.sendPacing?.reconcileDue();

    // Last: provider reads can be slow and must never delay durable recovery.
    await this.reconcileConnectionObservations();
  }

  /**
   * Startup and 60 s observation of connected and restricted WAHA connections,
   * including restricted disconnected sessions. Provider reads run outside any
   * transaction with bounded concurrency and a per-read timeout; every
   * connection is isolated, and a failed or unavailable read changes nothing
   * (absence of evidence never clears a restriction). Results feed the same
   * reducer as authenticated webhooks. Never relinks automatically.
   *
   * The restriction and cap reads query WhatsApp itself, so healthy connections
   * get the restriction read only in the startup pass.
   */
  async reconcileConnectionObservations(): Promise<void> {
    const { sessionLifecycle, connections, observations } = this;
    if (!sessionLifecycle || !connections || !observations) {
      return;
    }
    let targets;
    try {
      targets = await connections.listConnectionsForObservation(
        CONNECTION_OBSERVATION_LIMIT,
      );
    } catch {
      this.logger.warn({ event: 'connection_observation_list_failed' });
      return;
    }
    const startup = !this.startupObserved;
    this.startupObserved = true;

    for (
      let offset = 0;
      offset < targets.length;
      offset += CONNECTION_OBSERVATION_CONCURRENCY
    ) {
      const slice = targets.slice(
        offset,
        offset + CONNECTION_OBSERVATION_CONCURRENCY,
      );
      await Promise.all(
        slice.map(async (target) => {
          try {
            let timer: ReturnType<typeof setTimeout> | undefined;
            const read = await Promise.race([
              sessionLifecycle.readConnection({
                tenantId: target.tenantId,
                connectionId: target.connectionId,
                providerInstanceKey: target.providerInstanceKey,
                verifyRestriction: startup || target.restricted,
                verifyCap: target.newContactsCapped,
              }),
              new Promise<null>((resolve) => {
                timer = setTimeout(
                  resolve,
                  CONNECTION_OBSERVATION_TIMEOUT_MS,
                  null,
                );
              }),
            ]).finally(() => clearTimeout(timer));
            if (read?.kind !== 'observed') {
              this.logger.warn({
                event: 'connection_observation_unavailable',
                tenantId: target.tenantId,
                failureCode:
                  read?.kind === 'failed' ? read.failure.code : 'timeout',
              });
              return;
            }
            await observations.apply(
              { tenantId: target.tenantId, connectionId: target.connectionId },
              observationInput(read.observation, 'poll', {
                expectedRevision: target.restrictionRevision,
              }),
            );
          } catch {
            this.logger.warn({
              event: 'connection_observation_failed',
              tenantId: target.tenantId,
            });
          }
        }),
      );
    }
  }
}
