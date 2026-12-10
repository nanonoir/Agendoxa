import { describe, expect, it } from 'vitest';
import { reconcileDeliveryTransition } from '../../src/modules/messaging/domain/delivery-state.js';

describe('reconcileDeliveryTransition (MSG-05)', () => {
  it('advances monotonically ACCEPTED -> DELIVERED -> READ and ignores late lower acks (WAHA seq 21)', () => {
    const r1 = reconcileDeliveryTransition({
      currentStatus: 'ACCEPTED',
      currentNeedsAttention: false,
      currentContradiction: false,
      incomingState: 'DELIVERED',
    });
    expect(r1).toEqual({
      nextStatus: 'DELIVERED',
      needsAttention: false,
      deliveryContradiction: false,
      changed: true,
    });

    const r2 = reconcileDeliveryTransition({
      currentStatus: 'DELIVERED',
      currentNeedsAttention: false,
      currentContradiction: false,
      incomingState: 'READ',
    });
    expect(r2).toEqual({
      nextStatus: 'READ',
      needsAttention: false,
      deliveryContradiction: false,
      changed: true,
    });

    // Late out-of-order DEVICE ack (observed in live WAHA qual-events.jsonl seq 21) never downgrades READ.
    const lateLower = reconcileDeliveryTransition({
      currentStatus: 'READ',
      currentNeedsAttention: false,
      currentContradiction: false,
      incomingState: 'DELIVERED',
    });
    expect(lateLower).toEqual({
      nextStatus: 'READ',
      needsAttention: false,
      deliveryContradiction: false,
      changed: false,
    });
  });

  it('distinguishes FAILED_UNCERTAIN (needsAttention) vs FAILED_DEFINITIVE and flags contradictions', () => {
    const uncertain = reconcileDeliveryTransition({
      currentStatus: 'ACCEPTED',
      currentNeedsAttention: false,
      currentContradiction: false,
      incomingState: 'FAILED',
      failureEvidence: 'uncertain',
    });
    expect(uncertain).toEqual({
      nextStatus: 'FAILED_UNCERTAIN',
      needsAttention: true,
      deliveryContradiction: false,
      changed: true,
    });

    const definitive = reconcileDeliveryTransition({
      currentStatus: 'ACCEPTED',
      currentNeedsAttention: false,
      currentContradiction: false,
      incomingState: 'FAILED',
      failureEvidence: 'definitive',
    });
    expect(definitive).toEqual({
      nextStatus: 'FAILED_DEFINITIVE',
      needsAttention: false,
      deliveryContradiction: false,
      changed: true,
    });

    // Contradiction: DELIVERED arriving after FAILED_DEFINITIVE preserves confirmation + flags contradiction.
    const contradiction = reconcileDeliveryTransition({
      currentStatus: 'FAILED_DEFINITIVE',
      currentNeedsAttention: false,
      currentContradiction: false,
      incomingState: 'DELIVERED',
    });
    expect(contradiction).toEqual({
      nextStatus: 'DELIVERED',
      needsAttention: true,
      deliveryContradiction: true,
      changed: true,
    });

    // Contradiction: FAILED after READ keeps READ + flags contradiction.
    const failedAfterRead = reconcileDeliveryTransition({
      currentStatus: 'READ',
      currentNeedsAttention: false,
      currentContradiction: false,
      incomingState: 'FAILED',
      failureEvidence: 'uncertain',
    });
    expect(failedAfterRead).toEqual({
      nextStatus: 'READ',
      needsAttention: true,
      deliveryContradiction: true,
      changed: true,
    });
  });

  it('never alters SUPPRESSED or REJECTED dispatches', () => {
    for (const status of ['SUPPRESSED', 'REJECTED'] as const) {
      expect(
        reconcileDeliveryTransition({
          currentStatus: status,
          currentNeedsAttention: false,
          currentContradiction: false,
          incomingState: 'DELIVERED',
        }),
      ).toEqual({
        nextStatus: status,
        needsAttention: false,
        deliveryContradiction: false,
        changed: false,
      });
    }
  });
});
