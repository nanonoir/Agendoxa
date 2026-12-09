// Two-phase non-transactional outbound dispatch & uncertain-outcome recovery
// service (MSG-05/06/07, ADR-0002, ADR-0003, CON-03 §4.3).
//
// Strict guarantees:
// - ZERO database transactions held open across WAHA HTTP calls.
// - TX1 (`claimDispatchForSubmission`) atomically enforces all controls:
//   blocked AI replies transition permanently to `SUPPRESSED` (never revived on handback).
// - At most ONE provider submission per `attemptId`; never resends blindly on `unknown`.
// - `unknown` outcomes enqueue `conversation.status-recovery.v1` (retryLimit: 0) and
//   reconcile via `transport.recoverStatus()` outside transactions.

import { randomUUID } from 'node:crypto';
import {
  createScheduledAction,
  type SchedulerPort,
} from '../../../../platform/jobs/index.js';
import type { TransactionRunner } from '../../../../platform/transactions/transaction-runner.js';
import type {
  MessagingIntakeRepository,
  OutboundDispatchRecord,
} from '../ports/messaging-intake.repository.js';
import type { MessagingTransportPort } from '../ports/messaging-transport.port.js';
import {
  ChannelConnectionStateError,
  ProviderUnavailableError,
} from '../../domain/messaging-errors.js';

const RECOVERY_DELAY_MS = 10_000;

export type DispatchExecutionResult =
  | { readonly kind: 'completed'; readonly dispatch: OutboundDispatchRecord }
  | {
      readonly kind: 'suppressed';
      readonly dispatch: OutboundDispatchRecord;
      readonly reason: string;
    }
  | { readonly kind: 'noop' };

export class OutboundDispatchService {
  constructor(
    private readonly transactions: TransactionRunner,
    private readonly intake: MessagingIntakeRepository,
    private readonly scheduler: SchedulerPort,
    private readonly transport: MessagingTransportPort | null,
    private readonly now: () => Date = () => new Date(),
  ) {}

  /**
   * Queues a new AI automatic reply dispatch inside an existing tenant transaction
   * and schedules `conversation.reply-dispatch.v1` atomically.
   */
  async enqueueAiReply(input: {
    readonly tenantId: string;
    readonly connectionId: string;
    readonly conversationId: string;
    readonly batchId: string;
    readonly recipientExternalId: string;
    readonly text: string;
    readonly authorizationRevision: string;
  }): Promise<OutboundDispatchRecord> {
    const now = this.now();
    const dispatchId = randomUUID();
    const attemptId = randomUUID();
    const correlationRef = randomUUID();

    return this.transactions.runInTenant(input.tenantId, async (scope) => {
      const dispatch = await this.intake.createOutboundDispatch(scope, {
        id: dispatchId,
        tenantId: input.tenantId,
        connectionId: input.connectionId,
        conversationId: input.conversationId,
        batchId: input.batchId,
        sourceKind: 'AI_REPLY',
        authorMembershipId: null,
        recipientExternalId: input.recipientExternalId,
        body: input.text,
        attemptId,
        correlationRef,
        authorizationRevision: input.authorizationRevision,
        now,
      });

      await this.scheduler.enqueue(
        scope,
        createScheduledAction({
          tenantId: input.tenantId,
          kind: 'conversation.reply-dispatch.v1',
          targetId: dispatch.id,
          generation: attemptId,
          dueAt: now.toISOString(),
        }),
      );

      return dispatch;
    });
  }

  /**
   * Executes one persisted outbound dispatch using two short transactions
   * separated by the external `transport.sendText` call.
   */
  async executeDispatch(
    tenantId: string,
    dispatchId: string,
  ): Promise<DispatchExecutionResult> {
    const startNow = this.now();

    // TX1: Linearization point — recheck controls, suppress permanently or claim SUBMITTING.
    const claim = await this.transactions.runInTenant(tenantId, (scope) =>
      this.intake.claimDispatchForSubmission(
        scope,
        tenantId,
        dispatchId,
        startNow,
      ),
    );

    if (claim.kind === 'not_found') {
      return { kind: 'noop' };
    }
    if (claim.kind === 'already_terminal_or_inflight') {
      return { kind: 'completed', dispatch: claim.dispatch };
    }
    if (claim.kind === 'suppressed') {
      return {
        kind: 'suppressed',
        dispatch: claim.dispatch,
        reason: claim.reason,
      };
    }
    if (claim.kind === 'blocked_manual') {
      throw new ChannelConnectionStateError(claim.reason);
    }

    if (!this.transport) {
      // Transport not configured: record `unknown` without blind retry.
      const unknownRecord = await this.recordUnknownAndScheduleRecovery(
        tenantId,
        claim.dispatch.id,
        claim.dispatch.attemptId,
      );
      if (claim.dispatch.sourceKind === 'CRM_MANUAL') {
        throw new ProviderUnavailableError('provider_unavailable');
      }
      return { kind: 'completed', dispatch: unknownRecord };
    }

    // External provider I/O strictly OUTSIDE any database transaction.
    let sendOutcome;
    try {
      sendOutcome = await this.transport.sendText({
        tenantId: claim.dispatch.tenantId,
        connectionId: claim.dispatch.connectionId,
        providerInstanceKey: claim.providerInstanceKey,
        conversationId: claim.dispatch.conversationId,
        dispatchId: claim.dispatch.id,
        attemptId: claim.dispatch.attemptId,
        correlationRef: claim.dispatch.correlationRef,
        recipientExternalId: claim.dispatch.recipientExternalId,
        text: claim.dispatch.body,
        authorizationRevision: claim.dispatch.authorizationRevision,
      });
    } catch {
      const unknownRecord = await this.recordUnknownAndScheduleRecovery(
        tenantId,
        claim.dispatch.id,
        claim.dispatch.attemptId,
      );
      return { kind: 'completed', dispatch: unknownRecord };
    }

    const doneNow = this.now();

    // TX2: Persist exact transport outcome; schedule recovery on `unknown`.
    const recorded = await this.transactions.runInTenant(
      tenantId,
      async (scope) => {
        if (sendOutcome.kind === 'accepted') {
          return this.intake.recordSubmissionOutcome(scope, {
            tenantId,
            dispatchId: claim.dispatch.id,
            outcome: {
              kind: 'accepted',
              providerMessageId: sendOutcome.providerMessageId,
              acceptedAt: new Date(sendOutcome.acceptedAt),
            },
            now: doneNow,
          });
        }

        if (sendOutcome.kind === 'rejected') {
          return this.intake.recordSubmissionOutcome(scope, {
            tenantId,
            dispatchId: claim.dispatch.id,
            outcome: {
              kind: 'rejected',
              rejectionCode: sendOutcome.rejection.code,
              occurredAt: doneNow,
            },
            now: doneNow,
          });
        }

        const updated = await this.intake.recordSubmissionOutcome(scope, {
          tenantId,
          dispatchId: claim.dispatch.id,
          outcome: {
            kind: 'unknown',
            occurredAt: doneNow,
          },
          now: doneNow,
        });

        await this.scheduler.enqueue(
          scope,
          createScheduledAction({
            tenantId,
            kind: 'conversation.status-recovery.v1',
            targetId: updated.id,
            generation: `rec-${updated.attemptId}`,
            dueAt: new Date(
              doneNow.getTime() + RECOVERY_DELAY_MS,
            ).toISOString(),
          }),
        );

        return updated;
      },
    );

    return { kind: 'completed', dispatch: recorded };
  }

  /**
   * Reconciles an `UNKNOWN` or crash-interrupted `SUBMITTING` dispatch via
   * `transport.recoverStatus()` outside DB transactions. Never resends!
   */
  async recoverUnknownDispatch(
    tenantId: string,
    dispatchId: string,
  ): Promise<OutboundDispatchRecord | null> {
    const snapshot = await this.transactions.runInTenant(
      tenantId,
      async (scope) => {
        const dispatch = await this.intake.findOutboundDispatchById(
          scope,
          tenantId,
          dispatchId,
        );
        if (!dispatch) {
          return null;
        }
        if (
          dispatch.dispatchStatus !== 'UNKNOWN' &&
          dispatch.dispatchStatus !== 'SUBMITTING'
        ) {
          return null;
        }
        const conn = await this.intake.readConnectionRuntimeControl(
          scope,
          tenantId,
          dispatch.connectionId,
        );
        if (!conn) {
          return null;
        }
        // If crashed in SUBMITTING, first mark UNKNOWN so state reflects uncertainty.
        if (dispatch.dispatchStatus === 'SUBMITTING') {
          await this.intake.recordSubmissionOutcome(scope, {
            tenantId,
            dispatchId: dispatch.id,
            outcome: { kind: 'unknown', occurredAt: this.now() },
            now: this.now(),
          });
        }
        return {
          dispatch,
          providerInstanceKey: conn.providerInstanceKey,
        };
      },
    );

    if (!snapshot || !this.transport) {
      return snapshot?.dispatch ?? null;
    }

    const recovered = await this.transport.recoverStatus({
      tenantId: snapshot.dispatch.tenantId,
      connectionId: snapshot.dispatch.connectionId,
      providerInstanceKey: snapshot.providerInstanceKey,
      correlationRef: snapshot.dispatch.correlationRef,
      ...(snapshot.dispatch.providerMessageId
        ? { providerMessageId: snapshot.dispatch.providerMessageId }
        : {}),
    });

    if (recovered.kind !== 'known') {
      // Unresolved or unsupported: keep UNKNOWN with needsAttention = true; never resend.
      return snapshot.dispatch;
    }

    const now = this.now();
    return this.transactions.runInTenant(tenantId, (scope) =>
      this.intake.applyDeliveryUpdate(scope, {
        tenantId,
        connectionId: snapshot.dispatch.connectionId,
        dispatchId: snapshot.dispatch.id,
        state: recovered.state,
        ...(recovered.state === 'FAILED'
          ? { failureEvidence: recovered.failureEvidence }
          : {}),
        occurredAt: new Date(recovered.observedAt),
        now,
      }),
    );
  }

  private async recordUnknownAndScheduleRecovery(
    tenantId: string,
    dispatchId: string,
    attemptId: string,
  ): Promise<OutboundDispatchRecord> {
    const now = this.now();
    return this.transactions.runInTenant(tenantId, async (scope) => {
      const updated = await this.intake.recordSubmissionOutcome(scope, {
        tenantId,
        dispatchId,
        outcome: { kind: 'unknown', occurredAt: now },
        now,
      });

      await this.scheduler.enqueue(
        scope,
        createScheduledAction({
          tenantId,
          kind: 'conversation.status-recovery.v1',
          targetId: updated.id,
          generation: `rec-${attemptId}`,
          dueAt: new Date(now.getTime() + RECOVERY_DELAY_MS).toISOString(),
        }),
      );

      return updated;
    });
  }
}
