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
// - A reply or handoff is applied only from its stored artifact. A missing one
//   fails the batch: no generic text and no escalation without its summary.

import { randomUUID } from 'node:crypto';
import { Logger, type OnModuleInit } from '@nestjs/common';
import type { CustomerDeletionRequestRecorder } from '../../modules/customers/contracts/customer-deletion-request-recorder.js';
import type {
  ConversationBatch,
  ConversationRuntimePort,
  RuntimeOutcome,
} from '../../modules/agent/conversation-runtime.js';
import type {
  ArtifactProducer,
  ReplyDraft,
  SummaryCause,
} from '../../modules/agent/runtime/conversation-graph.js';
import { composeCustomerReply, handoffOf, HANDOFFS } from './customer-reply.js';
import {
  batchFingerprint,
  isMutation,
} from '../../modules/agent/runtime/runtime-state.js';
import type {
  DraftToolOutcome,
  SlotSelection,
} from '../../modules/agent/tools/index.js';
import type {
  ConversationArtifactKind,
  ConversationArtifactRepository,
} from '../../modules/messaging/application/ports/conversation-artifact.repository.js';
import type { MessagingIntakeRepository } from '../../modules/messaging/application/ports/messaging-intake.repository.js';
import type {
  MessagingPresencePort,
  PresenceSignalResult,
  TypingSignalCommand,
} from '../../modules/messaging/application/ports/messaging-presence.port.js';
import type { ConversationConfirmationService } from '../../modules/messaging/application/use-cases/conversation-confirmation.service.js';
import type { HandoffControlsService } from '../../modules/messaging/application/use-cases/handoff-controls.service.js';
import type { OutboundDispatchService } from '../../modules/messaging/application/use-cases/outbound-dispatch.service.js';
import type {
  ReplyPurpose,
  ReplyValidity,
} from '../../modules/messaging/contracts/reply-validity.js';
import type { SendPacingService } from '../../modules/messaging/application/use-cases/send-pacing.service.js';
import type { ReplyPacingService } from '../../modules/messaging/application/use-cases/reply-pacing.service.js';
import {
  createScheduledAction,
  SAFE_DB_RETRY_POLICY,
  type ScheduledAction,
  type SchedulerPort,
} from '../../platform/jobs/index.js';
import type { PgBossWorkerService } from '../../platform/jobs/pg-boss-worker.service.js';
import type {
  TransactionRunner,
  TransactionScope,
} from '../../platform/transactions/transaction-runner.js';
import type { OperationNoticeConnector } from '../notifications/operation-notice-connector.js';

export const DRAFT_TEXT_RESOLVER = Symbol('DRAFT_TEXT_RESOLVER');

const BUSY_CONVERSATION_RESCHEDULE_MS = 2_000;
/** Runtime budget of a batch, counted from its first claim. */
const BATCH_BUDGET_MS = 30_000;

/** A prepared artifact as one batch attempt may reference it. */
export interface BatchArtifactRef {
  readonly batch: ConversationBatch;
  readonly artifactId: string;
}

/** Reads back what the runtime prepared. `null` means it cannot be used. */
export interface DraftTextResolver {
  /**
   * Outcome already prepared for this attempt by an earlier run that did not
   * reach dispatch, or `null` when nothing was prepared.
   */
  recoverOutcome(batch: ConversationBatch): Promise<RuntimeOutcome | null>;
  resolveReplyText(ref: BatchArtifactRef): Promise<string | null>;
  resolveSummaryText(ref: BatchArtifactRef): Promise<string | null>;
  /** How the draft was prepared, which decides whether it may still be sent. */
  resolveReplyPreparation?(ref: BatchArtifactRef): Promise<ReplyPreparation>;
}

export interface ReplyPreparation {
  /** Null on drafts prepared before paced sends: nothing can affirm them. */
  readonly purpose: ReplyPurpose | null;
  readonly validity: ReplyValidity | null;
}

const UNKNOWN_PREPARATION: ReplyPreparation = { purpose: null, validity: null };

function artifactAttempt(batch: ConversationBatch) {
  return {
    tenantId: batch.context.tenantId,
    conversationId: batch.context.conversationId,
    batchId: batch.batchId,
    controlRevision: batch.context.controlRevision,
  };
}

/**
 * Only the report of a command this turn completed is a `RESULT`: the change
 * exists, no later turn repeats it, and dropping the reply would leave the
 * customer without knowing it. Anything else (questions, refusals, reads) can
 * be said again by the turn of a newer message. Decided when the draft is
 * stored, where the tool outcome is known, so a recovered run keeps it.
 */
function replyPurposeOf(
  toolOutcome: DraftToolOutcome | null,
  validity: ReplyValidity | undefined,
): ReplyPurpose {
  if (validity) {
    return validity.kind === 'offer' ? 'OFFER' : 'CONFIRMATION';
  }
  return toolOutcome?.kind === 'ok' && isMutation(toolOutcome.tool)
    ? 'RESULT'
    : 'CONVERSATIONAL';
}

/**
 * `ArtifactProducer` + `DraftTextResolver` over messaging's durable artifacts:
 * pairs `GraphConversationRuntime` draft/summary creation with
 * `ConversationOrchestrationService` dispatch. Stores customer-safe text only.
 */
export class MessagingArtifactStore
  implements ArtifactProducer, DraftTextResolver
{
  constructor(
    private readonly transactions: TransactionRunner,
    private readonly artifacts: ConversationArtifactRepository,
    private readonly confirmations: Pick<
      ConversationConfirmationService,
      'bindPresentationInScope'
    >,
  ) {}

  async prepareDraft(
    batch: ConversationBatch,
    toolOutcome: DraftToolOutcome | null,
    draft?: ReplyDraft,
  ): Promise<{ id: string; offeredSlots: readonly SlotSelection[] } | null> {
    const { text, offeredSlots } = await composeCustomerReply(
      toolOutcome,
      draft,
    );
    const content = text.trim();
    const confirmationId =
      toolOutcome?.kind === 'ok' &&
      (toolOutcome.tool === 'prepareCustomerAction' ||
        toolOutcome.tool === 'createHold')
        ? toolOutcome.value.confirmationId
        : null;
    let validity: ReplyValidity | undefined;
    if (confirmationId) {
      validity = { kind: 'confirmation', confirmationId };
    } else if (offeredSlots.length > 0) {
      validity = { kind: 'offer', slots: offeredSlots };
    }
    const id = await this.store(
      batch,
      'REPLY_DRAFT',
      content,
      async (scope, artifactId) => {
        // Unbound, a later "si" proves nothing and changes nothing.
        if (confirmationId)
          await this.confirmations.bindPresentationInScope(scope, {
            tenantId: batch.context.tenantId,
            conversationId: batch.context.conversationId,
            batchId: batch.batchId,
            confirmationId,
            artifactId,
            presentedText: content,
          });
      },
      { replyPurpose: replyPurposeOf(toolOutcome, validity), validity },
    );
    return id ? { id, offeredSlots } : null;
  }

  prepareSummary(
    batch: ConversationBatch,
    cause: SummaryCause,
  ): Promise<string | null> {
    return this.store(batch, 'HANDOFF_SUMMARY', HANDOFFS[cause].summary);
  }

  async recoverOutcome(
    batch: ConversationBatch,
  ): Promise<RuntimeOutcome | null> {
    const [artifact, ...others] = await this.list(batch);
    if (!artifact) return null;
    // Conflicting or foreign-input artifacts are left for reconciliation.
    if (
      others.length > 0 ||
      artifact.batchFingerprint !== batchFingerprint(batch)
    )
      return { kind: 'failed', failure: { code: 'unavailable' } };
    return artifact.kind === 'REPLY_DRAFT'
      ? {
          kind: 'reply_prepared',
          draftId: artifact.id,
          sourceMessageIds: [...batch.context.sourceMessageIds],
        }
      : { kind: 'handed_off', summaryId: artifact.id };
  }

  async resolveReplyText(ref: BatchArtifactRef): Promise<string | null> {
    return (await this.read(ref, 'REPLY_DRAFT'))?.content ?? null;
  }

  async resolveReplyPreparation(
    ref: BatchArtifactRef,
  ): Promise<ReplyPreparation> {
    const draft = await this.read(ref, 'REPLY_DRAFT');
    return {
      purpose: draft?.replyPurpose ?? null,
      validity: draft?.validity ?? null,
    };
  }

  async resolveSummaryText(ref: BatchArtifactRef): Promise<string | null> {
    return (await this.read(ref, 'HANDOFF_SUMMARY'))?.content ?? null;
  }

  private async store(
    batch: ConversationBatch,
    kind: ConversationArtifactKind,
    content: string,
    bind?: (scope: TransactionScope, artifactId: string) => Promise<void>,
    preparation?: {
      readonly replyPurpose: ReplyPurpose;
      readonly validity: ReplyValidity | undefined;
    },
  ): Promise<string | null> {
    const fingerprint = batchFingerprint(batch);
    return this.transactions.runInTenant(
      batch.context.tenantId,
      async (scope) => {
        const stored = await this.artifacts.insertIfAbsent(scope, {
          ...artifactAttempt(batch),
          kind,
          batchFingerprint: fingerprint,
          content,
          ...preparation,
        });
        if (
          stored.content !== content ||
          stored.batchFingerprint !== fingerprint
        )
          return null;
        await bind?.(scope, stored.id);
        return stored.id;
      },
    );
  }

  private async read(
    { batch, artifactId }: BatchArtifactRef,
    kind: ConversationArtifactKind,
  ) {
    const fingerprint = batchFingerprint(batch);
    const found = (await this.list(batch)).find(
      (artifact) =>
        artifact.id === artifactId &&
        artifact.kind === kind &&
        artifact.batchFingerprint === fingerprint,
    );
    return found ?? null;
  }

  private list(batch: ConversationBatch) {
    return this.transactions.runInTenant(batch.context.tenantId, (scope) =>
      this.artifacts.listForAttempt(scope, artifactAttempt(batch)),
    );
  }
}
export class ConversationOrchestrationService implements OnModuleInit {
  private readonly logger = new Logger('AgentOrchestration');

  constructor(
    private readonly worker: PgBossWorkerService | null,
    private readonly transactions: TransactionRunner,
    private readonly intake: MessagingIntakeRepository,
    private readonly scheduler: SchedulerPort,
    private readonly runtime: ConversationRuntimePort,
    private readonly outbound: OutboundDispatchService,
    private readonly controls: HandoffControlsService,
    private readonly draftResolver: DraftTextResolver,
    private readonly confirmations: Pick<
      ConversationConfirmationService,
      'bindDispatchInScope'
    > &
      Partial<Pick<ConversationConfirmationService, 'hasUndispatchedInScope'>>,
    private readonly notices: Pick<OperationNoticeConnector, 'projectPending'>,
    private readonly deletionRequests?: CustomerDeletionRequestRecorder,
    private readonly now: () => Date = () => new Date(),
    private readonly presence: MessagingPresencePort | null = null,
    private readonly pacing: ReplyPacingService | null = null,
    /** Typing minimum and spacing of the sends of paced numbers. */
    private readonly sendPacing: SendPacingService | null = null,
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
    const runStartedAt = performance.now();

    // TX1: Claim batch exclusively under tenant + conversation lock (max 1 live run).
    const claimed = await this.transactions.runInTenant(
      action.tenantId,
      async (scope) => {
        const target = await this.intake.findBatchById(
          scope,
          action.tenantId,
          action.targetId,
        );
        if (!target || target.status !== 'READY') {
          return null;
        }

        const conversation = await this.intake.findConversationForUpdate(
          scope,
          action.tenantId,
          target.conversationId,
        );
        if (!conversation) {
          return null;
        }

        // The first read only locates the lock; another worker may claim first.
        const batch = await this.intake.findBatchById(
          scope,
          action.tenantId,
          target.id,
        );
        if (batch?.status !== 'READY') return null;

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

        const unauthorized =
          !conn ||
          conn.lifecycle !== 'ACTIVE' ||
          !conn.aiEnabled ||
          !tenantAiOn ||
          conversation.controlMode === 'HUMAN' ||
          !conversation.customerId ||
          batch.controlRevision !== `rev-${conversation.controlRevision}`;

        // A queued turn that the number can no longer serve (restricted, not
        // linked, or a first contact under a cap) has not started: it goes back
        // to its place in the queue instead of being dropped.
        if (
          !unauthorized &&
          batch.admissionId &&
          !batch.startedAt &&
          this.pacing &&
          (conn.restricted ||
            conn.status !== 'CONNECTED' ||
            (conn.newContactsCapped &&
              !(await this.intake.isReplyContactKnown(
                scope,
                action.tenantId,
                conversation.connectionId,
                conversation.externalIdentityId,
              ))))
        ) {
          await this.pacing.releaseAdmissionInScope(scope, batch, conversation);
          return null;
        }

        // A provider restriction stops new runs (and with them seen/typing,
        // which only start after this claim). Without a queue, a batch that was
        // already READY is superseded like any other blocked run.
        if (unauthorized || conn.restricted) {
          await this.pacing?.abandonAdmissionInScope(scope, batch);
          await this.intake.updateBatchStatus(
            scope,
            action.tenantId,
            batch.id,
            { status: 'SUPERSEDED', now: startNow },
          );
          // The released start may serve another conversation now, not at the
          // next planned wake. Last, because it takes the pacing lock.
          await this.pacing?.wakeInScope(scope, {
            tenantId: action.tenantId,
            connectionId: conversation.connectionId,
          });
          return null;
        }

        const claimId = randomUUID();
        // The budget starts at the first claim; a recovered run keeps it.
        const deadlineAt =
          batch.deadlineAt ?? new Date(startNow.getTime() + BATCH_BUDGET_MS);
        await this.intake.updateBatchStatus(scope, action.tenantId, batch.id, {
          status: 'RUNNING',
          claimId,
          startedAt: batch.startedAt ?? startNow,
          deadlineAt,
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
          deadlineAt: deadlineAt.toISOString(),
          context: {
            tenantId: batch.tenantId,
            connectionId: batch.connectionId,
            conversationId: batch.conversationId,
            requesterId: conversation.customerId,
            sourceMessageIds: [...batch.messageIds],
            controlRevision: batch.controlRevision,
          },
        };

        return {
          claimId,
          runtimeBatch,
          recipientExternalId: conversation.externalSenderId,
          providerInstanceKey: conn.providerInstanceKey,
          authorizationRevision: batch.controlRevision,
          suspended: conversation.ambiguitySuspended,
        };
      },
    );

    if (!claimed) {
      return null;
    }

    // An ambiguity suspension blocks automatic communication (ADR-0003), and
    // its turn is not paced: no "seen" and no "typing" either.
    const stopPresence = claimed.suspended
      ? () => {}
      : this.startPresence(claimed.runtimeBatch, {
          tenantId: action.tenantId,
          connectionId: claimed.runtimeBatch.context.connectionId,
          providerInstanceKey: claimed.providerInstanceKey,
          chatExternalId: claimed.recipientExternalId,
        });

    // Run LangGraph strictly OUTSIDE any database transaction. A recovered
    // batch reuses what was already prepared instead of running again.
    let outcome: RuntimeOutcome;
    let artifactText: string | null = null;
    let preparation = UNKNOWN_PREPARATION;
    try {
      outcome =
        (await this.draftResolver.recoverOutcome(claimed.runtimeBatch)) ??
        (await this.runtime.runBatch(claimed.runtimeBatch));
      // Resolve artifact text once outside TX2 before committing atomically.
      if (outcome.kind === 'reply_prepared' || outcome.kind === 'handed_off') {
        const batch = claimed.runtimeBatch;
        const text =
          outcome.kind === 'reply_prepared'
            ? await this.draftResolver.resolveReplyText({
                batch,
                artifactId: outcome.draftId,
              })
            : await this.draftResolver.resolveSummaryText({
                batch,
                artifactId: outcome.summaryId,
              });
        artifactText = text?.trim() || null;
        if (outcome.kind === 'reply_prepared') {
          preparation =
            (await this.draftResolver.resolveReplyPreparation?.({
              batch,
              artifactId: outcome.draftId,
            })) ?? UNKNOWN_PREPARATION;
        }
        if (!artifactText)
          outcome = { kind: 'failed', failure: { code: 'unavailable' } };
      }
    } catch {
      outcome = { kind: 'failed', failure: { code: 'unavailable' } };
    } finally {
      // A paced reply keeps "typing" until it is sent (BR-AGT-11).
      if (!this.sendPacing) stopPresence();
    }

    const doneNow = this.now();
    let replyQueued = false;

    // TX2: Atomically release conversation execution lock, persist batch outcome,
    // enqueue outbound AI reply or human escalation, and drain next READY batch.
    await this.transactions.runInTenant(action.tenantId, async (scope) => {
      const conversation = await this.intake.findConversationForUpdate(
        scope,
        action.tenantId,
        claimed.runtimeBatch.context.conversationId,
      );
      // Only the run that still owns the batch applies its outcome, so a
      // recovered or repeated run never replies or escalates twice.
      const current = await this.intake.findBatchById(
        scope,
        action.tenantId,
        claimed.runtimeBatch.batchId,
      );
      if (
        current?.status !== 'RUNNING' ||
        current.claimId !== claimed.claimId ||
        conversation?.activeBatchId !== claimed.runtimeBatch.batchId
      ) {
        outcome = { kind: 'superseded' };
        return;
      }
      // A stale automatic escalation must never replace a newer manual
      // takeover (or undo a handback). A reply has a separate durable
      // suppression decision at dispatch and still follows that path.
      if (
        outcome.kind === 'handed_off' &&
        (conversation.controlMode === 'HUMAN' ||
          `rev-${conversation.controlRevision}` !==
            claimed.authorizationRevision)
      ) {
        outcome = { kind: 'superseded' };
      }
      // The customer already wrote again: a conversational reply (at most
      // catalog reads, no offer or consent presentation) is outdated and
      // the next batch sees these messages in its history anyway.
      if (
        outcome.kind === 'reply_prepared' &&
        outcome.conversational &&
        conversation.inboundGeneration > current.inboundGeneration &&
        this.confirmations.hasUndispatchedInScope &&
        !(await this.confirmations.hasUndispatchedInScope(scope, {
          tenantId: action.tenantId,
          conversationId: conversation.id,
          batchId: claimed.runtimeBatch.batchId,
        }))
      ) {
        outcome = { kind: 'superseded' };
        await this.sendPacing?.requestRegeneration(
          scope,
          conversation,
          current,
        );
      }
      await this.intake.updateConversationState(
        scope,
        action.tenantId,
        conversation.id,
        { activeBatchId: null, now: doneNow },
      );

      if (outcome.kind === 'reply_prepared') {
        await this.intake.updateBatchStatus(
          scope,
          action.tenantId,
          claimed.runtimeBatch.batchId,
          {
            status: 'COMPLETED',
            draftId: outcome.draftId,
            draftText: artifactText,
            now: doneNow,
          },
        );
        if (artifactText) {
          // Enqueue outbound AI reply atomically inside TX2; TX1 of
          // OutboundDispatchService will recheck all 5 independent controls and
          // PERMANENTLY SUPPRESS if takeover/ambiguity/pause/AI-off intervened.
          const dispatch = await this.outbound.enqueueAiReplyInScope(scope, {
            tenantId: action.tenantId,
            connectionId: claimed.runtimeBatch.context.connectionId,
            conversationId: claimed.runtimeBatch.context.conversationId,
            batchId: claimed.runtimeBatch.batchId,
            recipientExternalId: claimed.recipientExternalId,
            text: artifactText,
            authorizationRevision: claimed.authorizationRevision,
            now: doneNow,
            paced: {
              generationStartedAt: startNow,
              ...preparation,
            },
          });
          replyQueued = true;
          await this.confirmations.bindDispatchInScope(scope, {
            tenantId: action.tenantId,
            conversationId: claimed.runtimeBatch.context.conversationId,
            batchId: claimed.runtimeBatch.batchId,
            dispatchId: dispatch.id,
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
        const handoff = handoffOf(artifactText ?? '');
        if (handoff === HANDOFFS.deletion_requested && this.deletionRequests) {
          await this.deletionRequests.recordDeletionRequestInScope(scope, {
            tenantId: action.tenantId,
            customerId: claimed.runtimeBatch.context.requesterId,
            now: doneNow,
          });
        }
        await this.controls.escalateToHumanInScope(scope, {
          tenantId: action.tenantId,
          connectionId: claimed.runtimeBatch.context.connectionId,
          conversationId: claimed.runtimeBatch.context.conversationId,
          reason: handoff.reason,
          summary: artifactText ?? '',
          now: doneNow,
        });
        // Authorized at the revision of this very escalation: any later
        // intervention by a person suppresses it at dispatch.
        await this.outbound.enqueueAiReplyInScope(scope, {
          tenantId: action.tenantId,
          connectionId: claimed.runtimeBatch.context.connectionId,
          conversationId: claimed.runtimeBatch.context.conversationId,
          batchId: claimed.runtimeBatch.batchId,
          recipientExternalId: claimed.recipientExternalId,
          text: handoff.closing,
          authorizationRevision: `rev-${conversation.controlRevision + 1}`,
          now: doneNow,
          paced: {
            generationStartedAt: startNow,
            purpose: 'HANDOFF_CLOSING',
          },
        });
        replyQueued = true;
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
        await this.sendPacing?.flagDroppedReplyInScope(scope, current);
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

      // The conversation is free: a turn waiting for it can be considered.
      // Last, because it takes the connection pacing lock.
      await this.pacing?.wakeInScope(scope, {
        tenantId: action.tenantId,
        connectionId: claimed.runtimeBatch.context.connectionId,
      });
    });

    if (this.sendPacing && !replyQueued) stopPresence();

    // After commit and whatever the outcome: a command may have committed in a
    // run that failed later, or in the one this attempt recovered.
    await this.notices.projectPending(action.tenantId);

    // Per-tenant outcome & handoff metrics (AGT-04 D7): zero customer/batch IDs or text.
    this.logger.log({
      event: 'agent_run_outcome',
      tenantId: action.tenantId,
      outcome: outcome.kind,
      ...(outcome.kind === 'handed_off'
        ? { handoffReason: handoffOf(artifactText ?? '').reason }
        : {}),
      ...(outcome.kind === 'failed'
        ? { failureCode: outcome.failure.code }
        : {}),
      latencyMs: Math.round(performance.now() - runStartedAt),
    });

    return outcome;
  }

  /**
   * Best-effort read receipt and typing indicator for a claimed batch. Runs
   * detached so the provider can neither delay nor change the run; the returned
   * callback queues `stopTyping` behind the signals already in flight.
   */
  private startPresence(
    batch: ConversationBatch,
    chat: TypingSignalCommand,
  ): () => void {
    const presence = this.presence;
    if (!presence) return () => {};

    // A restriction may arrive after the claim: no indication reaches a
    // restricted number (INV-MSG-11).
    const unlessRestricted = async (
      send: () => Promise<PresenceSignalResult | null>,
    ): Promise<PresenceSignalResult | null> => {
      const connection = await this.transactions.runInTenant(
        chat.tenantId,
        (scope) =>
          this.intake.readConnectionRuntimeControl(
            scope,
            chat.tenantId,
            chat.connectionId,
          ),
      );
      return !connection || connection.restricted ? null : send();
    };

    const started = (async () => {
      await this.signalPresence(chat.tenantId, 'mark_read', async () => {
        const providerMessageIds = await this.transactions.runInTenant(
          chat.tenantId,
          (scope) =>
            this.intake.listInboundProviderMessageIds(
              scope,
              chat.tenantId,
              batch.context.conversationId,
              batch.messageIds,
            ),
        );
        return providerMessageIds.length > 0
          ? unlessRestricted(() =>
              presence.markRead({ ...chat, providerMessageIds }),
            )
          : null;
      });
      await this.signalPresence(chat.tenantId, 'start_typing', () =>
        unlessRestricted(() => presence.startTyping(chat)),
      );
    })();

    return () => {
      void started.then(() =>
        this.signalPresence(chat.tenantId, 'stop_typing', () =>
          unlessRestricted(() => presence.stopTyping(chat)),
        ),
      );
    };
  }

  /** Never rejects. Logs no chat, message or provider error details. */
  private async signalPresence(
    tenantId: string,
    signal: 'mark_read' | 'start_typing' | 'stop_typing',
    send: () => Promise<PresenceSignalResult | null>,
  ): Promise<void> {
    let failureCode: string;
    try {
      const result = await send();
      if (result?.kind !== 'failed') return;
      failureCode = result.failure.code;
    } catch {
      failureCode = 'unavailable';
    }
    this.logger.warn({
      event: 'agent_presence_failed',
      tenantId,
      signal,
      failureCode,
    });
  }
}
