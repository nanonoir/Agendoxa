// Pure monotonic delivery state reconciliation (MSG-05, ADR-0002, CON-03 §4.3).
// Plain TypeScript only: zero framework, DB, or provider SDK imports.
//
// Invariants:
// - Positive delivery progress is strictly monotonic: ACCEPTED < DELIVERED < READ.
//   An out-of-order lower ack (e.g. DEVICE after READ, observed in live WAHA/GOWS
//   qual-events.jsonl seq 21) never downgrades a higher confirmation.
// - Post-acceptance FAILED without definitive proof becomes FAILED_UNCERTAIN
//   with `needsAttention: true`.
// - Contradictions (DELIVERED/READ after FAILED_*, or FAILED_* after DELIVERED/READ)
//   preserve the positive confirmation, flag `deliveryContradiction: true` and
//   `needsAttention: true`, and never authorize an automatic resend.

import type { OutboundDispatchStatus } from '@agendoxa/shared';
import type {
  DeliveryState,
  FailureEvidence,
} from '../application/ports/messaging-transport.port.js';

const POSITIVE_RANK: Partial<Record<OutboundDispatchStatus, number>> = {
  ACCEPTED: 1,
  DELIVERED: 2,
  READ: 3,
};

export interface DeliveryReconciliationResult {
  readonly nextStatus: OutboundDispatchStatus;
  readonly needsAttention: boolean;
  readonly deliveryContradiction: boolean;
  readonly changed: boolean;
}

export function reconcileDeliveryTransition(input: {
  readonly currentStatus: OutboundDispatchStatus;
  readonly currentNeedsAttention: boolean;
  readonly currentContradiction: boolean;
  readonly incomingState: DeliveryState;
  readonly failureEvidence?: FailureEvidence;
}): DeliveryReconciliationResult {
  const {
    currentStatus,
    currentNeedsAttention,
    currentContradiction,
    incomingState,
    failureEvidence,
  } = input;

  // Suppressed or pre-acceptance rejected dispatches never take delivery acks.
  if (currentStatus === 'SUPPRESSED' || currentStatus === 'REJECTED') {
    return {
      nextStatus: currentStatus,
      needsAttention: currentNeedsAttention,
      deliveryContradiction: currentContradiction,
      changed: false,
    };
  }

  if (incomingState === 'UNKNOWN') {
    if (
      currentStatus === 'PENDING_SEND' ||
      currentStatus === 'SUBMITTING' ||
      currentStatus === 'UNKNOWN'
    ) {
      const changed = currentStatus !== 'UNKNOWN' || !currentNeedsAttention;
      return {
        nextStatus: 'UNKNOWN',
        needsAttention: true,
        deliveryContradiction: currentContradiction,
        changed,
      };
    }
    return {
      nextStatus: currentStatus,
      needsAttention: currentNeedsAttention,
      deliveryContradiction: currentContradiction,
      changed: false,
    };
  }

  if (incomingState === 'FAILED') {
    const failedStatus: OutboundDispatchStatus =
      failureEvidence === 'definitive'
        ? 'FAILED_DEFINITIVE'
        : 'FAILED_UNCERTAIN';

    // Contradiction: FAILED arriving after DELIVERED or READ.
    if (currentStatus === 'DELIVERED' || currentStatus === 'READ') {
      return {
        nextStatus: currentStatus,
        needsAttention: true,
        deliveryContradiction: true,
        changed: !currentNeedsAttention || !currentContradiction,
      };
    }

    // Never downgrade FAILED_DEFINITIVE to FAILED_UNCERTAIN.
    if (
      currentStatus === 'FAILED_DEFINITIVE' &&
      failedStatus === 'FAILED_UNCERTAIN'
    ) {
      return {
        nextStatus: currentStatus,
        needsAttention: currentNeedsAttention,
        deliveryContradiction: currentContradiction,
        changed: false,
      };
    }

    const nextAttention =
      currentNeedsAttention || failedStatus === 'FAILED_UNCERTAIN';
    return {
      nextStatus: failedStatus,
      needsAttention: nextAttention,
      deliveryContradiction: currentContradiction,
      changed:
        currentStatus !== failedStatus ||
        currentNeedsAttention !== nextAttention,
    };
  }

  // Incoming is ACCEPTED | DELIVERED | READ.
  const incomingStatus: OutboundDispatchStatus = incomingState;
  const incomingRank = POSITIVE_RANK[incomingStatus] ?? 0;
  const currentRank = POSITIVE_RANK[currentStatus] ?? 0;

  // Contradiction: positive delivery confirmation arriving after FAILED_*.
  if (
    currentStatus === 'FAILED_DEFINITIVE' ||
    currentStatus === 'FAILED_UNCERTAIN'
  ) {
    if (incomingStatus === 'DELIVERED' || incomingStatus === 'READ') {
      return {
        nextStatus: incomingStatus,
        needsAttention: true,
        deliveryContradiction: true,
        changed: true,
      };
    }
    // Late ACCEPTED after FAILED_*: record contradiction without clearing FAILED.
    return {
      nextStatus: currentStatus,
      needsAttention: true,
      deliveryContradiction: true,
      changed: !currentNeedsAttention || !currentContradiction,
    };
  }

  if (incomingRank > currentRank) {
    // Clearing UNKNOWN attention once positive delivery arrives (unless already contradictory).
    const nextAttention = currentContradiction
      ? true
      : currentStatus === 'UNKNOWN'
        ? false
        : currentNeedsAttention;
    return {
      nextStatus: incomingStatus,
      needsAttention: nextAttention,
      deliveryContradiction: currentContradiction,
      changed: true,
    };
  }

  // Out-of-order equal or lower positive rank -> monotonic no-op.
  return {
    nextStatus: currentStatus,
    needsAttention: currentNeedsAttention,
    deliveryContradiction: currentContradiction,
    changed: false,
  };
}
