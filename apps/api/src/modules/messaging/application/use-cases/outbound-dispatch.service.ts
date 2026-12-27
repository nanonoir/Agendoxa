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
import type {
  TransactionRunner,
  TransactionScope,
} from '../../../../platform/transactions/transaction-runner.js';
import type {
  MessagingIntakeRepository,
  OutboundDispatchRecord,
} from '../ports/messaging-intake.repository.js';
import type {
  MessagingTransportPort,
  SendOutcome,
} from '../ports/messaging-transport.port.js';
import {
  ChannelConnectionStateError,
  ProviderUnavailableError,
} from '../../domain/messaging-errors.js';
import type { ConnectionObservationService } from './connection-observation.service.js';

const RECOVERY_DELAY_MS = 10_000;
const UNKNOWN_RECOVERY_MAX_AGE_MS = 24 * 60 * 60 * 1_000;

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
    /** Persists restriction signals that travel with a send outcome. */
    private readonly observations: ConnectionObservationService | null = null,
  ) {}

  /**
   * Queues a new AI automatic reply dispatch inside an existing caller
   * transaction so batch completion + dispatch creation + job enqueue commit atomically.
   */
  async enqueueAiReplyInScope(
    scope: TransactionScope,
    input: {
      readonly tenantId: string;
      readonly connectionId: string;
      readonly conversationId: string;
      readonly batchId: string;
      readonly recipientExternalId: string;
      readonly text: string;
      readonly authorizationRevision: string;
      readonly now?: Date;
    },
  ): Promise<OutboundDispatchRecord> {
    const now = input.now ?? this.now();
    const dispatchId = randomUUID();
    const attemptId = randomUUID();
    const correlationRef = randomUUID();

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
  }

  /**
   * Queues a new AI automatic reply dispatch in its own tenant transaction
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
    return this.transactions.runInTenant(input.tenantId, (scope) =>
      this.enqueueAiReplyInScope(scope, input),
    );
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
    const claim = await this.transactions.runInTenant(
      tenantId,
      async (scope) => {
        const result = await this.intake.claimDispatchForSubmission(
          scope,
          tenantId,
          dispatchId,
          startNow,
        );
        // The sender is told it failed, so it must not go out later from a
        // recovery job once the connection is back.
        if (result.kind === 'blocked_manual') {
          await this.intake.recordSubmissionOutcome(scope, {
            tenantId,
            dispatchId,
            outcome: {
              kind: 'failed_definitive',
              rejectionCode: result.reason,
              occurredAt: startNow,
            },
            now: startNow,
          });
        }
        return result;
      },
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
      // No external provider request was made: record FAILED_DEFINITIVE rather
      // than UNKNOWN so recovery does not poll for a never-sent message.
      const failedAt = this.now();
      const failedRecord = await this.transactions.runInTenant(
        tenantId,
        (scope) =>
          this.intake.recordSubmissionOutcome(scope, {
            tenantId,
            dispatchId: claim.dispatch.id,
            outcome: {
              kind: 'failed_definitive',
              rejectionCode: 'provider_unavailable',
              occurredAt: failedAt,
            },
            now: failedAt,
          }),
      );
      if (claim.dispatch.sourceKind === 'CRM_MANUAL') {
        throw new ProviderUnavailableError('provider_unavailable');
      }
      return { kind: 'completed', dispatch: failedRecord };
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
    // A restriction signal travelling with the outcome is persisted in the same
    // transaction: the signal never replaces or upgrades the delivery result.
    const recorded = await this.transactions.runInTenant(
      tenantId,
      async (scope) => {
        const result = await this.recordSendOutcome(
          scope,
          tenantId,
          claim.dispatch,
          sendOutcome,
          doneNow,
        );
        if (sendOutcome.signals && this.observations) {
          await this.observations.applyInScope(
            scope,
            { tenantId, connectionId: claim.dispatch.connectionId },
            {
              source: 'send_signal',
              signals: sendOutcome.signals,
              observedAt: doneNow,
            },
          );
        }
        return result;
      },
    );

    return { kind: 'completed', dispatch: recorded };
  }

  private async recordSendOutcome(
    scope: TransactionScope,
    tenantId: string,
    claimed: OutboundDispatchRecord,
    sendOutcome: SendOutcome,
    doneNow: Date,
  ): Promise<OutboundDispatchRecord> {
    if (sendOutcome.kind === 'accepted') {
      return this.intake.recordSubmissionOutcome(scope, {
        tenantId,
        dispatchId: claimed.id,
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
        dispatchId: claimed.id,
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
      dispatchId: claimed.id,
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
        dueAt: new Date(doneNow.getTime() + RECOVERY_DELAY_MS).toISOString(),
      }),
    );

    return updated;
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
        let currentDispatch = dispatch;
        if (dispatch.dispatchStatus === 'SUBMITTING') {
          const ts = this.now();
          currentDispatch = await this.intake.recordSubmissionOutcome(scope, {
            tenantId,
            dispatchId: dispatch.id,
            outcome: { kind: 'unknown', occurredAt: ts },
            now: ts,
          });
        }
        return {
          dispatch: currentDispatch,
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

    const now = this.now();
    if (recovered.kind !== 'known') {
      // Unresolved or unsupported: advance `updatedAt` for fair backoff and
      // transition to terminal `FAILED_UNCERTAIN` after max age; never resend.
      const terminalCutoff = new Date(
        now.getTime() - UNKNOWN_RECOVERY_MAX_AGE_MS,
      );
      return this.transactions.runInTenant(tenantId, (scope) =>
        this.intake.touchUnknownDispatchRecoveryAttempt(scope, {
          tenantId,
          dispatchId: snapshot.dispatch.id,
          now,
          terminalCutoff,
        }),
      );
    }

    return this.transactions.runInTenant(tenantId, (scope) =>
      this.intake.applyDeliveryUpdate(scope, {
        tenantId,
        connectionId: snapshot.dispatch.connectionId,
        dispatchId: snapshot.dispatch.id,
        ...(recovered.providerMessageId
          ? { providerMessageId: recovered.providerMessageId }
          : {}),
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
