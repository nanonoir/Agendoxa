// Reply queue of a number: waits, wakes and admission before generation
// (BR-AGT-07–14, INV-MSG-12, ADR-0007, design msg-waha §B).
//
// Lock order: conversation, then connection guard, then the wait, and the
// connection pacing row LAST. A wake admits at most one conversation and, in
// the same transaction, materializes its batch, records the start, enqueues
// `conversation.batch-ready.v1` and arranges the next wake.

import { randomUUID } from 'node:crypto';
import {
  createScheduledAction,
  type SchedulerPort,
} from '../../../../platform/jobs/index.js';
import type {
  TransactionRunner,
  TransactionScope,
} from '../../../../platform/transactions/transaction-runner.js';
import type {
  ConversationBatchRecord,
  ConversationRowState,
  MessagingIntakeRepository,
} from '../ports/messaging-intake.repository.js';
import type {
  PacingAdmissionDecision,
  ReplyPacingPolicy,
} from '../ports/reply-pacing-policy.port.js';
import type {
  ConnectionRef,
  QueuedReply,
  ReplyQueueRepository,
} from '../ports/reply-queue.repository.js';

/** A wake job that is this late is treated as lost. */
const OVERDUE_WAKE_MS = 30_000;
const UNCLAIMED_READY_MS = 30_000;
const ADMISSION_ATTEMPTS = 3;
const RETRY_WAKE_MS = 1_000;

export type WakeOutcome = 'admitted' | 'discarded' | 'waiting' | 'stale';

export interface UrgencyTarget {
  readonly conversationId: string;
  readonly customerId: string | null;
}

interface Evaluation {
  /**
   * `unpaced` runs a turn whose reply is suppressed (ambiguity suspension): it
   * sends nothing, so it takes no start, gap or new-contact slot.
   */
  readonly decision: PacingAdmissionDecision | { readonly kind: 'unpaced' };
  readonly candidate: QueuedReply | null;
}

const WAIT_FOR_EVENT: Evaluation = {
  decision: { kind: 'wait', until: null },
  candidate: null,
};

function isJobsDisabledError(error: unknown): boolean {
  return error instanceof Error && error.message.includes('JOBS_ENABLED=false');
}

export class ReplyPacingService {
  constructor(
    private readonly transactions: TransactionRunner,
    private readonly intake: MessagingIntakeRepository,
    private readonly queue: ReplyQueueRepository,
    private readonly scheduler: SchedulerPort,
    private readonly policy: ReplyPacingPolicy,
    private readonly now: () => Date = () => new Date(),
  ) {}

  get slowStartMs(): number {
    return this.policy.slowStartMs;
  }

  /** Grouping: one wait per conversation instead of a batch. */
  async enqueueWaitInScope(
    scope: TransactionScope,
    conversation: ConversationRowState,
    queuedAt: Date,
  ): Promise<void> {
    const now = this.now();
    const ref = {
      tenantId: conversation.tenantId,
      connectionId: conversation.connectionId,
    };
    await this.queue.upsertWait(scope, {
      ...ref,
      conversationId: conversation.id,
      queuedAt,
      inboundGeneration: conversation.inboundGeneration,
      controlRevision: `rev-${conversation.controlRevision}`,
      quietUntil: queuedAt,
      now,
    });
    await this.wakeInScope(scope, ref, now);
  }

  /**
   * Makes sure a number with waits is woken no later than `dueAt`. Takes the
   * pacing lock, so call it after every other lock.
   */
  async wakeInScope(
    scope: TransactionScope,
    ref: ConnectionRef,
    dueAt: Date = this.now(),
  ): Promise<void> {
    if (!(await this.queue.hasWaits(scope, ref))) return;
    const now = this.now();
    const pacing = await this.queue.lockPacing(scope, ref, now);
    // A pending or running wake that is early enough already covers this: every
    // wake decides again under this lock, so it sees what we commit. Replacing
    // it would let frequent messages starve the queue. An overdue one is lost.
    if (
      pacing.wakeDueAt &&
      pacing.wakeDueAt <= dueAt &&
      pacing.wakeDueAt.getTime() > now.getTime() - OVERDUE_WAKE_MS
    ) {
      return;
    }
    await this.schedule(scope, ref, pacing.wakeGeneration, dueAt);
  }

  /** Waiting conversations whose urgency the business owner must report. */
  listUrgencyTargets(ref: ConnectionRef): Promise<UrgencyTarget[]> {
    return this.transactions.runInTenant(ref.tenantId, async (scope) =>
      (await this.queue.listQueued(scope, ref)).map(
        ({ conversationId, customerId }) => ({ conversationId, customerId }),
      ),
    );
  }

  /**
   * One wake of a number. `holdExpiries` are the live holds by customer ID; a
   * hint orders the queue and never authorizes anything.
   */
  async runWake(
    ref: ConnectionRef,
    generation: number,
    holdExpiries: ReadonlyMap<string, Date> = new Map(),
  ): Promise<WakeOutcome> {
    const current = await this.transactions.runInTenant(
      ref.tenantId,
      async (scope) => {
        const pacing = await this.queue.readPacing(scope, ref);
        if (pacing?.wakeGeneration !== generation) return false;
        await this.applyUrgency(scope, ref, holdExpiries);
        return true;
      },
    );
    if (!current) return 'stale';

    for (let attempt = 0; attempt < ADMISSION_ATTEMPTS; attempt += 1) {
      // Select without the pacing lock, then confirm under the ordered locks.
      const preview = await this.transactions.runInTenant(
        ref.tenantId,
        (scope) => this.evaluate(scope, ref),
      );
      const outcome = preview.candidate
        ? await this.admit(ref, generation, preview.candidate)
        : await this.postpone(ref, generation);
      if (outcome !== 'retry') return outcome;
    }
    await this.transactions.runInTenant(ref.tenantId, async (scope) => {
      const now = this.now();
      const pacing = await this.queue.lockPacing(scope, ref, now);
      if (pacing.wakeGeneration !== generation) return;
      await this.schedule(
        scope,
        ref,
        generation,
        new Date(now.getTime() + RETRY_WAKE_MS),
      );
    });
    return 'waiting';
  }

  /**
   * Gives an admitted turn that never started back to the queue, in the same
   * position, when the number can no longer serve it. The caller holds the
   * conversation lock. Returns false when the batch is not such a turn.
   */
  async releaseAdmissionInScope(
    scope: TransactionScope,
    batch: ConversationBatchRecord,
    conversation: ConversationRowState,
  ): Promise<boolean> {
    if (!batch.admissionId || batch.startedAt) return false;
    const now = this.now();
    const admission = await this.queue.deleteAdmission(
      scope,
      batch.tenantId,
      batch.id,
    );
    await this.queue.dissolveBatch(scope, batch.tenantId, batch.id);
    await this.enqueueWaitInScope(
      scope,
      conversation,
      admission?.queuedAt ?? now,
    );
    return true;
  }

  /** Releases the start of an admitted turn abandoned before generating. */
  async abandonAdmissionInScope(
    scope: TransactionScope,
    batch: ConversationBatchRecord,
  ): Promise<void> {
    if (!batch.admissionId || batch.startedAt) return;
    await this.queue.deleteAdmission(scope, batch.tenantId, batch.id);
  }

  /**
   * Startup and periodic recovery: lost or overdue wakes and `READY` batches
   * without a live job. Every repair is rechecked by the job it enqueues, so a
   * duplicate can neither admit nor charge twice.
   */
  async reconcileDue(): Promise<void> {
    const now = this.now();
    for (const ref of await this.queue.listStalledQueues(
      new Date(now.getTime() - OVERDUE_WAKE_MS),
    )) {
      await this.transactions.runInTenant(ref.tenantId, (scope) =>
        this.wakeInScope(scope, ref, now),
      );
    }
    for (const target of await this.queue.listUnclaimedReadyBatches(
      new Date(now.getTime() - UNCLAIMED_READY_MS),
    )) {
      await this.transactions.runInTenant(target.tenantId, async (scope) => {
        const batch = await this.intake.findBatchById(
          scope,
          target.tenantId,
          target.batchId,
        );
        if (batch?.status !== 'READY') return;
        // Never claimed before the queue existed and already out of budget:
        // answering now would be a stale reply.
        if (
          !batch.admissionId &&
          !batch.startedAt &&
          batch.deadlineAt &&
          batch.deadlineAt <= now
        ) {
          await this.supersedeExpiredInScope(scope, batch, now);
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
  }

  /**
   * The conversation was busy with this batch, so its wait could not be served:
   * wake the queue. Lock order: conversation first, pacing row last.
   */
  private async supersedeExpiredInScope(
    scope: TransactionScope,
    batch: ConversationBatchRecord,
    now: Date,
  ): Promise<void> {
    const { tenantId, connectionId, conversationId } = batch;
    await this.intake.findConversationForUpdate(
      scope,
      tenantId,
      conversationId,
    );
    // A claim may have won the conversation lock.
    const current = await this.intake.findBatchById(scope, tenantId, batch.id);
    if (current?.status !== 'READY' || current.startedAt) return;
    await this.intake.updateBatchStatus(scope, tenantId, batch.id, {
      status: 'SUPERSEDED',
      now,
    });
    await this.wakeInScope(scope, { tenantId, connectionId }, now);
  }

  private async applyUrgency(
    scope: TransactionScope,
    ref: ConnectionRef,
    holdExpiries: ReadonlyMap<string, Date>,
  ): Promise<void> {
    const queued = await this.queue.listQueued(scope, ref);
    const confirmations = await this.queue.listPendingConfirmationExpiries(
      scope,
      ref.tenantId,
      queued.map((q) => q.conversationId),
      this.now(),
    );
    const hints = new Map<string, Date | null>();
    for (const entry of queued) {
      const expiries = [
        entry.customerId ? holdExpiries.get(entry.customerId) : undefined,
        confirmations.get(entry.conversationId),
      ].filter((value): value is Date => value !== undefined);
      const next = expiries.length
        ? new Date(Math.min(...expiries.map((value) => value.getTime())))
        : null;
      if (next?.getTime() !== entry.urgentUntil?.getTime()) {
        hints.set(entry.conversationId, next);
      }
    }
    await this.queue.setUrgency(scope, ref, hints);
  }

  /** The policy's view of the queue right now. */
  private async evaluate(
    scope: TransactionScope,
    ref: ConnectionRef,
  ): Promise<Evaluation> {
    const now = this.now();
    const connection = await this.queue.readConnectionState(scope, ref);
    const tenantAi = await this.intake.readTenantAiState(scope, ref.tenantId);
    // A blocked number is woken again by the observation that frees it, or by
    // reconciliation: never by a tight loop.
    if (
      !connection ||
      connection.lifecycle !== 'ACTIVE' ||
      connection.status !== 'CONNECTED' ||
      connection.restricted ||
      !connection.aiEnabled ||
      !tenantAi.aiEnabled ||
      (tenantAi.aiDisabledUntil && tenantAi.aiDisabledUntil > now)
    ) {
      return WAIT_FOR_EVENT;
    }

    const queued = await this.queue.listQueued(scope, ref);
    const quiet = queued.filter((q) => q.quietUntil <= now);
    // An ambiguity suspension blocks communication, not the turn (ADR-0003):
    // it still runs, outside the shared limits. A provider cap holds it like
    // any other first contact.
    const suspended = quiet.find(
      (q) => q.suspended && (q.known || !connection.newContactsCapped),
    );
    if (suspended) {
      return { decision: { kind: 'unpaced' }, candidate: suspended };
    }
    const pacing = await this.queue.readPacing(scope, ref);
    const decision = this.policy.admit({
      now,
      candidates: quiet.filter((q) => !q.suspended),
      starts: await this.queue.listStarts(
        scope,
        ref,
        new Date(now.getTime() - this.policy.historyWindowMs),
      ),
      contacted: await this.queue.listFirstContactSends(
        scope,
        ref,
        new Date(now.getTime() - this.policy.historyWindowMs),
      ),
      knownStreak: pacing?.knownStreak ?? 0,
      slowStartUntil: connection.slowStartUntil,
      newContactsCapped: connection.newContactsCapped,
    });
    if (decision.kind === 'admit') {
      const candidate =
        quiet.find((q) => q.id === decision.candidateId) ?? null;
      return { decision, candidate };
    }
    const nextQuiet = queued
      .filter((q) => q.quietUntil > now)
      .map((q) => q.quietUntil.getTime());
    const instants = [
      ...nextQuiet,
      ...(decision.until ? [decision.until.getTime()] : []),
    ];
    return {
      candidate: null,
      decision: {
        kind: 'wait',
        until: instants.length ? new Date(Math.min(...instants)) : null,
      },
    };
  }

  /** Records when to look again, confirmed under the pacing lock. */
  private postpone(
    ref: ConnectionRef,
    generation: number,
  ): Promise<WakeOutcome | 'retry'> {
    return this.transactions.runInTenant(ref.tenantId, async (scope) => {
      const pacing = await this.queue.lockPacing(scope, ref, this.now());
      if (pacing.wakeGeneration !== generation) return 'stale';
      const { decision } = await this.evaluate(scope, ref);
      if (decision.kind !== 'wait') return 'retry';
      await this.schedule(scope, ref, generation, decision.until);
      return 'waiting';
    });
  }

  private admit(
    ref: ConnectionRef,
    generation: number,
    selected: QueuedReply,
  ): Promise<WakeOutcome | 'retry'> {
    return this.transactions.runInTenant(ref.tenantId, async (scope) => {
      const { tenantId, connectionId } = ref;
      const conversation = await this.intake.findConversationForUpdate(
        scope,
        tenantId,
        selected.conversationId,
      );
      if (!conversation) return 'retry';
      await this.queue.readConnectionState(scope, ref, 'share');
      const wait = await this.queue.findWaitForUpdate(
        scope,
        tenantId,
        connectionId,
        conversation.id,
      );
      if (!wait) return 'retry';
      const now = this.now();
      const pacing = await this.queue.lockPacing(scope, ref, now);
      if (pacing.wakeGeneration !== generation) return 'stale';

      const discard = async (): Promise<WakeOutcome> => {
        await this.queue.deleteWait(scope, tenantId, wait.id);
        await this.intake.suppressUnbatchedEligibleMessages(scope, {
          tenantId,
          conversationId: conversation.id,
        });
        await this.schedule(scope, ref, generation, now);
        return 'discarded';
      };
      // Exact control revision: any intervention since grouping discards.
      if (
        conversation.controlMode === 'HUMAN' ||
        !conversation.customerId ||
        wait.controlRevision !== `rev-${conversation.controlRevision}`
      ) {
        return discard();
      }

      const { decision, candidate } = await this.evaluate(scope, ref);
      if (decision.kind === 'wait' || candidate?.id !== wait.id) {
        return 'retry';
      }
      const admissionId = randomUUID();
      const batch = await this.intake.createReadyBatchForGeneration(scope, {
        tenantId,
        connectionId,
        conversationId: conversation.id,
        expectedGeneration: conversation.inboundGeneration,
        controlRevision: wait.controlRevision,
        admissionId,
        now,
      });
      if (batch?.admissionId !== admissionId) return discard();
      await this.queue.deleteWait(scope, tenantId, wait.id);
      if (decision.kind === 'admit') {
        await this.queue.recordAdmission(scope, {
          ...ref,
          externalIdentityId: conversation.externalIdentityId,
          batchId: batch.id,
          occurredAt: now,
          firstContact: decision.firstContact,
          immediate: decision.immediate,
          gapMs: decision.gapMs,
          queuedAt: wait.queuedAt,
        });
        await this.queue.updatePacing(scope, ref, {
          knownStreak: decision.knownStreak,
          nextStartAt: new Date(now.getTime() + decision.gapMs),
          now,
        });
      }
      await this.scheduler.enqueue(
        scope,
        createScheduledAction({
          tenantId,
          kind: 'conversation.batch-ready.v1',
          targetId: batch.id,
          generation: String(batch.inboundGeneration),
          dueAt: now.toISOString(),
        }),
      );
      const next = (await this.evaluate(scope, ref)).decision;
      await this.schedule(
        scope,
        ref,
        generation,
        next.kind === 'wait' ? next.until : now,
      );
      return 'admitted';
    });
  }

  /**
   * Persists the next wake with a new generation: re-enqueuing the key of the
   * running job would collide with it (ADR-0005). The pacing row must be locked.
   */
  private async schedule(
    scope: TransactionScope,
    ref: ConnectionRef,
    generation: number,
    dueAt: Date | null,
  ): Promise<void> {
    const now = this.now();
    if (!dueAt) {
      await this.queue.updatePacing(scope, ref, { wakeDueAt: null, now });
      return;
    }
    const next = generation + 1;
    await this.queue.updatePacing(scope, ref, {
      wakeGeneration: next,
      wakeDueAt: dueAt,
      now,
    });
    try {
      await this.scheduler.enqueue(
        scope,
        createScheduledAction({
          tenantId: ref.tenantId,
          kind: 'conversation.pacing-wake.v1',
          targetId: ref.connectionId,
          generation: String(next),
          dueAt: dueAt.toISOString(),
        }),
      );
    } catch (error) {
      // Reconciliation wakes the queue once jobs run again.
      if (!isJobsDisabledError(error)) throw error;
    }
  }
}
