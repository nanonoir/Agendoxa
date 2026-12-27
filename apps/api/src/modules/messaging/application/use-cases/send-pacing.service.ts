// Spacing of actual submissions on a paced number (BR-AGT-11/12/14, INV-MSG-12,
// ADR-0007, design msg-waha §B/C "final submission boundary").
//
// Every method runs on the caller's transaction, which already holds the
// conversation lock, and takes the connection pacing row LAST. Nothing here
// sleeps: an early send is left pending and scheduled again as a new job.

import type {
  TransactionRunner,
  TransactionScope,
} from '../../../../platform/transactions/transaction-runner.js';
import {
  createScheduledAction,
  type SchedulerPort,
} from '../../../../platform/jobs/index.js';
import type { ReplyValidity } from '../../contracts/reply-validity.js';
import type {
  ConversationBatchRecord,
  ConversationRowState,
  MessagingIntakeRepository,
  OutboundDispatchRecord,
  SubmissionGate,
} from '../ports/messaging-intake.repository.js';
import type { ReplyPacingPolicy } from '../ports/reply-pacing-policy.port.js';
import type {
  ConnectionRef,
  ReplyQueueRepository,
} from '../ports/reply-queue.repository.js';
import type {
  ReplyValidityRequest,
  ReplyValidityVerifier,
} from '../ports/reply-validity.port.js';
import { CONVERSATION_DEBOUNCE_WINDOW_MS } from './webhook-intake.service.js';
import type { ReplyPacingService } from './reply-pacing.service.js';

/** An overdue unsent reply this old has lost its job. */
const OVERDUE_DISPATCH_MS = 30_000;
/**
 * WhatsApp drops a typing indication by itself after some seconds. A send that
 * is held back renews it only in this last stretch, every `TYPING_RENEW_MS`.
 */
const TYPING_WINDOW_MS = 20_000;
const TYPING_RENEW_MS = 10_000;

/**
 * Replies that stopped holding before they were sent, or that were prepared
 * before pacing and cannot be verified. Neither is ever sent as it is.
 */
const NO_LONGER_VALID = 'offer_expired';
const UNVERIFIED_LEGACY = 'unverified_legacy';
const SUPERSEDED = 'superseded_by_customer';
/**
 * How many times in a row an input is answered again without a new customer
 * message. After that the conversation is left for a person.
 */
const MAX_REPLACEMENTS = 2;

export interface Deferral {
  /** Show typing again: the send is close. */
  readonly renewTyping: boolean;
}

function isJobsDisabledError(error: unknown): boolean {
  return error instanceof Error && error.message.includes('JOBS_ENABLED=false');
}

export class SendPacingService {
  private verifier: ReplyValidityVerifier | null = null;

  constructor(
    private readonly transactions: TransactionRunner,
    private readonly intake: MessagingIntakeRepository,
    private readonly queue: ReplyQueueRepository,
    private readonly scheduler: SchedulerPort,
    private readonly policy: ReplyPacingPolicy,
    private readonly pacing: ReplyPacingService,
    private readonly now: () => Date = () => new Date(),
  ) {}

  /** The booking owners answer whether an offer or confirmation still holds. */
  useValidityVerifier(verifier: ReplyValidityVerifier): void {
    this.verifier = verifier;
  }

  /** Typing minimum of a prepared reply, as its earliest send. */
  prepare(
    text: string,
    generationStartedAt: Date,
    now: Date,
  ): { readonly notBefore: Date; readonly generationMs: number } {
    const generationMs = Math.max(
      0,
      now.getTime() - generationStartedAt.getTime(),
    );
    const delay = this.policy.typingDelayMs(text.length, generationMs);
    return { notBefore: new Date(now.getTime() + delay), generationMs };
  }

  /**
   * Fresh business answer for an offer or confirmation, asked outside any
   * transaction before every claim. Without a verifier nothing is affirmed.
   */
  async verify(tenantId: string, dispatchId: string): Promise<boolean> {
    const request = await this.transactions.runInTenant(
      tenantId,
      async (scope): Promise<ReplyValidityRequest | null> => {
        const dispatch = await this.intake.findOutboundDispatchById(
          scope,
          tenantId,
          dispatchId,
        );
        const validity = dispatch?.validityRef;
        if (dispatch?.dispatchStatus !== 'PENDING_SEND' || !validity) {
          return null;
        }
        const conversation = await this.intake.findConversationForUpdate(
          scope,
          tenantId,
          dispatch.conversationId,
        );
        if (!conversation?.customerId) return null;
        const subject = await this.subjectOf(scope, tenantId, validity);
        return subject
          ? {
              tenantId,
              connectionId: dispatch.connectionId,
              conversationId: conversation.id,
              requesterId: conversation.customerId,
              controlRevision: dispatch.authorizationRevision,
              subject,
            }
          : null;
      },
    );
    return request && this.verifier ? this.verifier(request) : false;
  }

  /**
   * Decision for an automatic reply inside its claim. `stillValid` is the
   * answer `verify` gave just before; `deferred` receives the new schedule.
   */
  replyGate(
    scope: TransactionScope,
    stillValid: boolean,
    deferred: (deferral: Deferral) => void,
  ): SubmissionGate {
    return async ({ dispatch, conversation }) => {
      const now = this.now();
      const batch = dispatch.batchId
        ? await this.intake.findBatchById(
            scope,
            dispatch.tenantId,
            dispatch.batchId,
          )
        : null;
      const newerInbound =
        batch !== null &&
        conversation.inboundGeneration > batch.inboundGeneration;
      let unsendable: string | null = null;
      if (dispatch.replyPurpose === null) {
        unsendable = UNVERIFIED_LEGACY;
      } else if (
        (dispatch.replyPurpose === 'OFFER' ||
          dispatch.replyPurpose === 'CONFIRMATION') &&
        (!stillValid ||
          !dispatch.validityRef ||
          !(await this.subjectOf(
            scope,
            dispatch.tenantId,
            dispatch.validityRef,
          )))
      ) {
        unsendable = NO_LONGER_VALID;
      }
      if (unsendable) {
        const answered = await this.replaceReply(
          scope,
          dispatch,
          conversation,
          batch,
        );
        return {
          kind: 'suppress',
          reason: unsendable,
          needsAttention: !answered,
        };
      }
      if (dispatch.replyPurpose === 'CONVERSATIONAL' && newerInbound) {
        await this.requestRegeneration(scope, conversation, batch);
        return { kind: 'suppress', reason: SUPERSEDED };
      }

      const ref = refOf(dispatch);
      const known = await this.intake.isReplyContactKnown(
        scope,
        ref.tenantId,
        ref.connectionId,
        conversation.externalIdentityId,
      );
      const record = await this.queue.lockPacing(scope, ref, now);
      // A reschedule overwrites `notBefore`, so the extra wait of a similar
      // reply is read from its own record.
      const heldUntil = dispatch.similarityCheckedAt
        ? dispatch.similarityCheckedAt.getTime() + (dispatch.extraDelayMs ?? 0)
        : 0;
      const decision = this.policy.submit({
        now,
        notBefore:
          heldUntil > (dispatch.notBefore?.getTime() ?? 0)
            ? new Date(heldUntil)
            : dispatch.notBefore,
        nextSendAt: record.nextSendAt,
        externalIdentityId: conversation.externalIdentityId,
        known,
        contacted: await this.queue.listFirstContactSends(
          scope,
          ref,
          new Date(now.getTime() - this.policy.historyWindowMs),
        ),
      });
      if (decision.kind === 'wait') {
        deferred(await this.defer(scope, dispatch, decision.until, now));
        return { kind: 'defer' };
      }
      // Once per dispatch, at the first instant it could go out.
      if (!dispatch.similarityCheckedAt) {
        const extraDelayMs = await this.checkSimilarity(scope, dispatch, now);
        if (extraDelayMs > 0) {
          const until = new Date(now.getTime() + extraDelayMs);
          deferred(await this.defer(scope, dispatch, until, now));
          return { kind: 'defer' };
        }
      }
      await this.reserve(scope, dispatch, conversation, {
        known,
        gapMs: decision.gapMs,
        now,
        nextSendAt: record.nextSendAt,
      });
      return { kind: 'send' };
    };
  }

  /**
   * Compares with the recent automatic replies of the number, under its pacing
   * lock, and records the outcome. The bodies never leave this method.
   */
  private async checkSimilarity(
    scope: TransactionScope,
    dispatch: OutboundDispatchRecord,
    now: Date,
  ): Promise<number> {
    const { count, windowMs } = this.policy.similarity;
    const extraDelayMs = this.policy.similarityDelayMs(
      dispatch.body,
      await this.queue.listRecentReplyBodies(
        scope,
        refOf(dispatch),
        new Date(now.getTime() - windowMs),
        count,
      ),
    );
    await this.queue.recordSimilarityCheck(
      scope,
      dispatch.tenantId,
      dispatch.id,
      { checkedAt: now, extraDelayMs },
    );
    return extraDelayMs;
  }

  /** A CRM reply goes out at once and pushes the automatic ones back. */
  manualGate(scope: TransactionScope): SubmissionGate {
    return async ({ dispatch, conversation }) => {
      const now = this.now();
      const ref = refOf(dispatch);
      const known = await this.intake.isReplyContactKnown(
        scope,
        ref.tenantId,
        ref.connectionId,
        conversation.externalIdentityId,
      );
      const record = await this.queue.lockPacing(scope, ref, now);
      await this.reserve(scope, dispatch, conversation, {
        known,
        gapMs: this.policy.gapMs(known),
        now,
        nextSendAt: record.nextSendAt,
      });
      return { kind: 'send' };
    };
  }

  /**
   * A confirmed reply sent from the phone counts at its real instant. It
   * cannot be prevented, only recorded once. Takes the pacing lock: call last.
   */
  async recordNativeInScope(
    scope: TransactionScope,
    input: ConnectionRef & {
      readonly externalIdentityId: string;
      readonly providerMessageId: string;
      readonly occurredAt: Date;
      readonly known: boolean;
    },
  ): Promise<void> {
    const { known, ...activity } = input;
    const now = this.now();
    const record = await this.queue.lockPacing(scope, input, now);
    const gapMs = this.policy.gapMs(known);
    const recorded = await this.queue.recordSend(scope, {
      ...activity,
      kind: 'NATIVE',
      firstContact: !known,
      gapMs,
    });
    if (recorded) {
      await this.push(scope, input, record.nextSendAt, {
        at: input.occurredAt,
        gapMs,
        now,
      });
    }
  }

  /**
   * Something else must answer instead of `dispatch`: the turn of a newer
   * message, or the same input again with today's state. A turn that admitted
   * a command is never run again. False when a person has to look.
   */
  private async replaceReply(
    scope: TransactionScope,
    dispatch: OutboundDispatchRecord,
    conversation: ConversationRowState,
    batch: ConversationBatchRecord | null,
  ): Promise<boolean> {
    // The closing of a handoff: the conversation is already with a person.
    if (conversation.controlMode === 'HUMAN') return true;
    if (!batch) return false;
    // Nobody expects an answer from before pacing any more once it is this old:
    // writing now would be an unsolicited message. A newer customer message has
    // its own turn.
    if (dispatch.replyPurpose === null && this.isStale(dispatch, batch)) {
      return false;
    }
    const { tenantId } = dispatch;
    const admitted = await this.queue.hasAdmittedCommand(
      scope,
      tenantId,
      batch.id,
    );
    if (conversation.inboundGeneration > batch.inboundGeneration) {
      await this.requestRegeneration(scope, conversation, batch);
      return !admitted;
    }
    const replaced = await this.queue.countSuppressedReplies(
      scope,
      tenantId,
      conversation.id,
      [NO_LONGER_VALID, UNVERIFIED_LEGACY],
    );
    if (
      admitted ||
      replaced >= MAX_REPLACEMENTS ||
      !(await this.queue.reopenBatchMessages(scope, tenantId, batch.id))
    ) {
      return false;
    }
    // One batch per inbound generation: answering again needs a new one.
    const reopened = await this.intake.updateConversationState(
      scope,
      tenantId,
      conversation.id,
      {
        inboundGeneration: conversation.inboundGeneration + 1,
        now: this.now(),
      },
    );
    await this.requestRegeneration(scope, reopened, batch);
    return true;
  }

  /** By its turn too: a draft recovered late gets a new dispatch. */
  private isStale(
    dispatch: OutboundDispatchRecord,
    batch: ConversationBatchRecord,
  ): boolean {
    const preparedAt = Math.min(
      dispatch.createdAt.getTime(),
      batch.deadlineAt?.getTime() ?? Infinity,
    );
    return this.now().getTime() - preparedAt > this.policy.attentionAfterMs;
  }

  /**
   * A turn failed and leaves nothing to send. If it was to answer instead of a
   * reply that was dropped, a person has to look at that one.
   */
  async flagDroppedReplyInScope(
    scope: TransactionScope,
    failed: ConversationBatchRecord,
  ): Promise<void> {
    await this.queue.flagLastSuppressedReply(
      scope,
      failed,
      [NO_LONGER_VALID, UNVERIFIED_LEGACY, SUPERSEDED],
      this.now(),
    );
  }

  /**
   * The reply of `replaced` will not be sent: queue the conversation again with
   * priority, waiting since the same instant. Earlier turns are history; no
   * command is replayed.
   */
  async requestRegeneration(
    scope: TransactionScope,
    conversation: ConversationRowState,
    replaced: ConversationBatchRecord | null,
  ): Promise<void> {
    const now = this.now();
    const queuedAt =
      replaced &&
      (await this.queue.findTurnQueuedAt(
        scope,
        conversation.tenantId,
        replaced.id,
      ));
    const lastMessageAt = conversation.lastMessageAt ?? now;
    await this.queue.upsertWait(scope, {
      tenantId: conversation.tenantId,
      connectionId: conversation.connectionId,
      conversationId: conversation.id,
      queuedAt: queuedAt ?? now,
      inboundGeneration: conversation.inboundGeneration,
      controlRevision: `rev-${conversation.controlRevision}`,
      quietUntil: new Date(
        lastMessageAt.getTime() + CONVERSATION_DEBOUNCE_WINDOW_MS,
      ),
      regeneration: true,
      now,
    });
  }

  /** Startup and periodic recovery of overdue unsent automatic replies. */
  async reconcileDue(): Promise<void> {
    const now = this.now();
    const before = new Date(now.getTime() - OVERDUE_DISPATCH_MS);
    for (const target of await this.queue.listDueDispatches(before)) {
      await this.transactions.runInTenant(target.tenantId, async (scope) => {
        const dispatch = await this.intake.findOutboundDispatchById(
          scope,
          target.tenantId,
          target.dispatchId,
        );
        if (
          dispatch?.dispatchStatus !== 'PENDING_SEND' ||
          dispatch.updatedAt > before
        ) {
          return;
        }
        await this.schedule(scope, dispatch, now, now);
      });
    }
  }

  /** What Messaging itself can still affirm about an offer or confirmation. */
  private async subjectOf(
    scope: TransactionScope,
    tenantId: string,
    validity: ReplyValidity,
  ): Promise<ReplyValidityRequest['subject'] | null> {
    const now = this.now();
    if (validity.kind === 'confirmation') {
      const live = await this.queue.findLiveConfirmation(
        scope,
        tenantId,
        validity.confirmationId,
        now,
      );
      return live ? { kind: 'confirmation', action: live.action } : null;
    }
    return validity.slots.every((slot) => Date.parse(slot.startAt) > +now)
      ? { kind: 'offer', slots: validity.slots }
      : null;
  }

  private async defer(
    scope: TransactionScope,
    dispatch: OutboundDispatchRecord,
    until: Date,
    now: Date,
  ): Promise<Deferral> {
    const remaining = until.getTime() - now.getTime();
    const renewTyping = remaining <= TYPING_WINDOW_MS;
    const dueAt = renewTyping
      ? Math.min(until.getTime(), now.getTime() + TYPING_RENEW_MS)
      : until.getTime() - TYPING_WINDOW_MS;
    await this.schedule(scope, dispatch, new Date(dueAt), now);
    return { renewTyping };
  }

  /** A new generation: the running job's own key cannot be enqueued again. */
  private async schedule(
    scope: TransactionScope,
    dispatch: OutboundDispatchRecord,
    dueAt: Date,
    now: Date,
  ): Promise<void> {
    const sendGeneration = dispatch.sendGeneration + 1;
    await this.intake.rescheduleDispatch(
      scope,
      dispatch.tenantId,
      dispatch.id,
      {
        sendGeneration,
        notBefore: dueAt,
        now,
      },
    );
    try {
      await this.scheduler.enqueue(
        scope,
        createScheduledAction({
          tenantId: dispatch.tenantId,
          kind: 'conversation.reply-dispatch.v1',
          targetId: dispatch.id,
          generation: sendJobGeneration({ ...dispatch, sendGeneration }),
          dueAt: dueAt.toISOString(),
        }),
      );
    } catch (error) {
      // Reconciliation schedules it once jobs run again.
      if (!isJobsDisabledError(error)) throw error;
    }
  }

  private async reserve(
    scope: TransactionScope,
    dispatch: OutboundDispatchRecord,
    conversation: ConversationRowState,
    input: {
      readonly known: boolean;
      readonly gapMs: number;
      readonly now: Date;
      readonly nextSendAt: Date | null;
    },
  ): Promise<void> {
    const ref = refOf(dispatch);
    await this.queue.recordSend(scope, {
      ...ref,
      externalIdentityId: conversation.externalIdentityId,
      kind: 'SUBMISSION',
      occurredAt: input.now,
      firstContact: !input.known,
      gapMs: input.gapMs,
      batchId: dispatch.batchId,
      dispatchId: dispatch.id,
      attemptId: dispatch.attemptId,
    });
    await this.push(scope, ref, input.nextSendAt, {
      at: input.now,
      gapMs: input.gapMs,
      now: input.now,
    });
  }

  /** The reserved boundary only moves forward. */
  private async push(
    scope: TransactionScope,
    ref: ConnectionRef,
    current: Date | null,
    send: { readonly at: Date; readonly gapMs: number; readonly now: Date },
  ): Promise<void> {
    const next = new Date(send.at.getTime() + send.gapMs);
    if (current && current >= next) return;
    await this.queue.updatePacing(scope, ref, {
      nextSendAt: next,
      now: send.now,
    });
  }

  /** A proven refusal releases the first-contact use of the attempt. */
  releaseRejectedInScope(
    scope: TransactionScope,
    tenantId: string,
    attemptId: string,
  ): Promise<void> {
    return this.queue.markSendRejected(scope, tenantId, attemptId);
  }

  /** After a claim frees the conversation. Takes the pacing lock: call last. */
  wakeInScope(scope: TransactionScope, ref: ConnectionRef): Promise<void> {
    return this.pacing.wakeInScope(scope, ref);
  }
}

function refOf(dispatch: OutboundDispatchRecord): ConnectionRef {
  return {
    tenantId: dispatch.tenantId,
    connectionId: dispatch.connectionId,
  };
}

/** The only send job generation that may still act on a dispatch. */
export function sendJobGeneration(dispatch: {
  readonly attemptId: string;
  readonly sendGeneration: number;
}): string {
  return dispatch.sendGeneration === 0
    ? dispatch.attemptId
    : `send-${dispatch.sendGeneration}`;
}
