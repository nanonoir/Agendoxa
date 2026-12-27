// Transactional entry point of the connection restriction reducer
// (BR-CH-08–13, INV-MSG-11, BR-AUD-01).
//
// Every writer of provider connection evidence (webhooks, session reads, the
// QR flow, send signals) goes through here. It serializes on the connection
// row, reduces, persists status + error + restriction state in one write and
// records one `SYSTEM` audit event per restriction episode transition (never
// per poll). Provider I/O always happens before and outside this transaction.

import type { ChannelConnectionStatus } from '@agendoxa/shared';
import type {
  TransactionRunner,
  TransactionScope,
} from '../../../../platform/transactions/transaction-runner.js';
import type {
  ChannelConnectionRecord,
  ChannelConnectionRepository,
} from '../ports/channel-connection.repository.js';
import type { MessagingAuditWriter } from '../ports/messaging-audit.port.js';
import type { MessagingIntakeRepository } from '../ports/messaging-intake.repository.js';
import type {
  ConnectionObservation,
  ConnectionSignals,
} from '../ports/messaging-transport.port.js';
import type { ReplyPacingService } from './reply-pacing.service.js';
import {
  reduceConnectionObservation,
  type ObservationInput,
  type ObservationSource,
} from './connection-restriction.reducer.js';

export interface ConnectionKey {
  readonly tenantId: string;
  readonly connectionId: string;
}

/** Neutral provider signals of an observation (no status, no identity). */
export function signalsOf(observation: ConnectionSignals): ConnectionSignals {
  return {
    ...(observation.restriction !== undefined
      ? { restriction: observation.restriction }
      : {}),
    ...(observation.restrictionEndsAt !== undefined
      ? { restrictionEndsAt: observation.restrictionEndsAt }
      : {}),
    ...(observation.temporaryBan !== undefined
      ? { temporaryBan: observation.temporaryBan }
      : {}),
    ...(observation.loggedOut !== undefined
      ? { loggedOut: observation.loggedOut }
      : {}),
    ...(observation.pairing !== undefined
      ? { pairing: observation.pairing }
      : {}),
    ...(observation.cap !== undefined ? { cap: observation.cap } : {}),
    ...(observation.warning !== undefined
      ? { warning: observation.warning }
      : {}),
  };
}

/** Reducer input for a normalized provider observation. */
export function observationInput(
  observation: ConnectionObservation,
  source: ObservationSource,
  extra: { readonly expectedRevision?: number } = {},
): ObservationInput {
  const status: ChannelConnectionStatus | undefined = observation.stateUnknown
    ? undefined
    : observation.state === 'CONNECTED'
      ? 'CONNECTED'
      : 'DISCONNECTED';
  return {
    source,
    ...(status !== undefined ? { status } : {}),
    signals: signalsOf(observation),
    observedAt: new Date(observation.observedAt),
    ...(extra.expectedRevision !== undefined
      ? { expectedRevision: extra.expectedRevision }
      : {}),
  };
}

export class ConnectionObservationService {
  constructor(
    private readonly transactions: TransactionRunner,
    private readonly connections: ChannelConnectionRepository,
    private readonly intake: MessagingIntakeRepository | null,
    private readonly audit: MessagingAuditWriter,
    private readonly now: () => Date = () => new Date(),
    private readonly pacing: Pick<
      ReplyPacingService,
      'wakeInScope' | 'slowStartMs'
    > | null = null,
  ) {}

  /** Applies an observation in its own tenant transaction. */
  apply(
    key: ConnectionKey,
    input: ObservationInput,
  ): Promise<ChannelConnectionRecord | null> {
    return this.transactions.runInTenant(key.tenantId, (scope) =>
      this.applyInScope(scope, key, input),
    );
  }

  /**
   * Applies an observation inside a caller transaction (the QR flow keeps its
   * own locked transaction). The connection row is locked here.
   */
  async applyInScope(
    scope: TransactionScope,
    key: ConnectionKey,
    input: ObservationInput,
  ): Promise<ChannelConnectionRecord | null> {
    const current = await this.connections.findByIdForUpdate(
      scope,
      key.tenantId,
      key.connectionId,
    );
    if (!current) {
      return null;
    }
    const now = this.now();
    const result = reduceConnectionObservation(
      {
        status: current.status,
        error: current.error,
        restriction: current.restriction,
        lastConnectedAt: current.lastConnectedAt
          ? new Date(current.lastConnectedAt)
          : null,
        updatedAt: new Date(current.updatedAt),
      },
      input,
      now,
      this.pacing?.slowStartMs,
    );
    if (result.stale || !result.write) {
      return current;
    }

    const written = await this.connections.applyConnectionState(
      scope,
      key.tenantId,
      key.connectionId,
      {
        status: result.status,
        error: result.error,
        restriction: result.restriction,
        ...(result.lastConnectedAt
          ? { lastConnectedAt: result.lastConnectedAt }
          : {}),
        now,
      },
    );

    for (const transition of result.transitions) {
      if (transition.kind === 'restricted') {
        await this.audit.record(scope, {
          tenantId: key.tenantId,
          action: 'channel_connection.restricted',
          targetType: 'channel_connection',
          targetId: key.connectionId,
          actorKind: 'SYSTEM',
          metadata: {
            requiresRelink: transition.requiresRelink,
            endKnown:
              (result.restriction.bannedUntil ??
                result.restriction.restrictedUntil) !== null,
          },
          occurredAt: now,
        });
      } else if (transition.kind === 'restriction_ended') {
        await this.audit.record(scope, {
          tenantId: key.tenantId,
          action: 'channel_connection.restriction_ended',
          targetType: 'channel_connection',
          targetId: key.connectionId,
          actorKind: 'SYSTEM',
          metadata: { reason: transition.reason },
          occurredAt: now,
        });
      }
    }

    // A paced number drains the backlog through its queue with slow start.
    // Without a queue it is held for human attention, never drained at once.
    if (this.pacing) {
      const freed =
        result.holdBacklog ||
        (result.status === 'CONNECTED' && current.status !== 'CONNECTED') ||
        result.transitions.some(({ kind }) => kind === 'cap_cleared');
      if (freed) await this.pacing.wakeInScope(scope, key);
    } else if (result.holdBacklog && this.intake) {
      await this.intake.suppressUnbatchedEligibleMessages(scope, {
        tenantId: key.tenantId,
        connectionId: key.connectionId,
      });
    }

    return written ?? current;
  }
}
