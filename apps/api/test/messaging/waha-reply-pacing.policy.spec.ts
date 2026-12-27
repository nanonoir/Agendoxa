import { describe, expect, it } from 'vitest';
import {
  readWahaPacingConfig,
  WahaReplyPacingPolicy,
} from '../../src/modules/messaging/adapters/out/waha/waha-reply-pacing.policy.js';
import type {
  PacingCandidate,
  PacingStart,
} from '../../src/modules/messaging/application/ports/reply-pacing-policy.port.js';

const T0 = Date.parse('2026-01-10T12:00:00.000Z');
const at = (seconds: number) => new Date(T0 + seconds * 1000);

function candidate(
  id: string,
  queuedAtSeconds: number,
  extra: Partial<PacingCandidate> = {},
): PacingCandidate {
  return {
    id,
    externalIdentityId: `identity-${id}`,
    queuedAt: at(queuedAtSeconds),
    urgentUntil: null,
    regeneration: false,
    known: false,
    ...extra,
  };
}

/** A tiny queue driver: admits in the order and at the instants decided. */
function simulate(
  policy: WahaReplyPacingPolicy,
  arrivals: readonly PacingCandidate[],
  options: {
    readonly slowStartUntil?: Date;
    readonly starts?: PacingStart[];
  } = {},
) {
  const pending = [...arrivals];
  const starts: PacingStart[] = [...(options.starts ?? [])];
  const admitted: Array<{
    id: string;
    at: number;
    immediate: boolean;
    gapMs: number;
    /** It was ready while the policy made the queue wait. */
    held: boolean;
  }> = [];
  const held = new Set<string>();
  let now = Math.min(...pending.map((c) => c.queuedAt.getTime()));
  let knownStreak = 0;
  while (pending.length > 0) {
    const ready = pending.filter((c) => c.queuedAt.getTime() <= now);
    const nextArrival = pending
      .filter((c) => c.queuedAt.getTime() > now)
      .map((c) => c.queuedAt.getTime());
    const decision = policy.admit({
      now: new Date(now),
      candidates: ready,
      starts: starts.filter(
        (s) => s.occurredAt.getTime() > now - policy.historyWindowMs,
      ),
      knownStreak,
      slowStartUntil: options.slowStartUntil ?? null,
      newContactsCapped: false,
    });
    if (decision.kind === 'wait') {
      for (const { id } of ready) held.add(id);
      const instants = [
        ...nextArrival,
        ...(decision.until ? [decision.until.getTime()] : []),
      ];
      if (instants.length === 0) break;
      const next = Math.min(...instants);
      expect(next).toBeGreaterThan(now);
      now = next;
      continue;
    }
    const index = pending.findIndex((c) => c.id === decision.candidateId);
    const [chosen] = pending.splice(index, 1);
    starts.push({
      externalIdentityId: chosen!.externalIdentityId,
      occurredAt: new Date(now),
      firstContact: decision.firstContact,
      immediate: decision.immediate,
      gapMs: decision.gapMs,
    });
    knownStreak = decision.knownStreak;
    admitted.push({
      id: chosen!.id,
      at: (now - T0) / 1000,
      immediate: decision.immediate,
      gapMs: decision.gapMs,
      held: held.has(chosen!.id),
    });
  }
  return admitted;
}

const gaps = (admitted: ReadonlyArray<{ at: number }>) =>
  admitted.slice(1).map((entry, index) => entry.at - admitted[index]!.at);

describe('WahaReplyPacingPolicy', () => {
  const policy = new WahaReplyPacingPolicy(readWahaPacingConfig({}), () => 0.5);

  it('starts three of ten new contacts at once and spaces the rest', () => {
    const arrivals = Array.from({ length: 10 }, (_, i) =>
      candidate(`c${i}`, i * 3.5),
    );
    const admitted = simulate(policy, arrivals);

    expect(admitted.map((a) => a.id)).toEqual(arrivals.map((a) => a.id));
    expect(admitted.slice(0, 3).map((a) => a.at)).toEqual([0, 3.5, 7]);
    // Every later start keeps the sampled 30 s, even as the burst window frees.
    expect(gaps(admitted).slice(2)).toEqual(Array(7).fill(30));
  });

  it.each([
    [0, 20],
    [0.999999, 40],
  ])('samples new-contact gaps within bounds (random %s)', (random, gap) => {
    const sampled = new WahaReplyPacingPolicy(
      readWahaPacingConfig({}),
      () => random,
    );
    const admitted = simulate(
      sampled,
      Array.from({ length: 5 }, (_, i) => candidate(`c${i}`, 0)),
    );
    expect(gaps(admitted)).toEqual([0, 0, gap, gap]);
  });

  it.each([
    [0, 3],
    [0.999999, 8],
  ])('samples known-contact gaps within bounds (random %s)', (random, gap) => {
    const sampled = new WahaReplyPacingPolicy(
      readWahaPacingConfig({}),
      () => random,
    );
    const admitted = simulate(
      sampled,
      Array.from({ length: 5 }, (_, i) =>
        candidate(`c${i}`, 0, { known: true }),
      ),
    );
    expect(gaps(admitted)).toEqual([0, 0, gap, gap]);
  });

  it('allows a new immediate allowance once the number has been idle', () => {
    const admitted = simulate(policy, [
      ...Array.from({ length: 3 }, (_, i) => candidate(`a${i}`, 0)),
      ...Array.from({ length: 3 }, (_, i) => candidate(`b${i}`, 120)),
    ]);
    expect(admitted.map((a) => a.at)).toEqual([0, 0, 0, 120, 120, 120]);
  });

  it('interleaves one new contact after three known ones', () => {
    const order = simulate(policy, [
      candidate('n1', 0),
      candidate('n2', 0),
      ...[1, 2, 3, 4, 5, 6, 7].map((i) =>
        candidate(`k${i}`, 0, { known: true }),
      ),
    ]).map((a) => a.id);
    expect(order).toEqual([
      'k1',
      'k2',
      'k3',
      'n1',
      'k4',
      'k5',
      'k6',
      'n2',
      'k7',
    ]);
  });

  it('serves live expiries first, then regenerations, without lifting limits', () => {
    const order = simulate(policy, [
      candidate('a-old', 0, { known: true }),
      candidate('b-expired', 0, { urgentUntil: at(-1), known: true }),
      candidate('y-urgent', 0, { urgentUntil: at(900) }),
      candidate('x-urgent', 0, { urgentUntil: at(600) }),
      candidate('z-again', 0, { regeneration: true, known: true }),
    ]);
    // First in, first out within a group, whatever expires first.
    expect(order.map((a) => a.id)).toEqual([
      'x-urgent',
      'y-urgent',
      'z-again',
      'a-old',
      'b-expired',
    ]);
    expect(order.filter((a) => a.immediate)).toHaveLength(3);
  });

  it('allows one immediate start during slow start', () => {
    const admitted = simulate(
      policy,
      Array.from({ length: 4 }, (_, i) => candidate(`c${i}`, 0)),
      { slowStartUntil: at(60) },
    );
    expect(gaps(admitted)).toEqual([30, 30, 30]);
  });

  describe('a contact arriving while the queue drains', () => {
    // 38 s after a new contact, 7.5 s after a known one.
    const slow = new WahaReplyPacingPolicy(readWahaPacingConfig({}), () => 0.9);
    const seven = Array.from({ length: 7 }, (_, i) => candidate(`n${i}`, 0));
    const timeline = (admitted: ReadonlyArray<{ id: string; at: number }>) =>
      admitted.map(({ id, at: start }) => [id, start]);

    it('lets a known one start now without releasing the older queue', () => {
      const admitted = simulate(slow, [
        ...seven,
        candidate('known', 105, { known: true }),
      ]);
      expect(timeline(admitted)).toEqual([
        ['n0', 0],
        ['n1', 0],
        ['n2', 0],
        ['n3', 38],
        ['n4', 76],
        ['known', 105],
        // 38 s after n4, not 7.5 s after the known contact.
        ['n5', 114],
        ['n6', 152],
      ]);
      expect(admitted[5]!.immediate).toBe(true);
    });

    it('queues a new one behind the older ones', () => {
      expect(
        timeline(simulate(slow, [...seven, candidate('late', 105)])).slice(3),
      ).toEqual([
        ['n3', 38],
        ['n4', 76],
        ['n5', 114],
        ['n6', 152],
        ['late', 190],
      ]);
    });

    it('keeps spacing the backlog of a restriction after the slow start', () => {
      const admitted = simulate(
        slow,
        [
          ...Array.from({ length: 5 }, (_, i) => candidate(`n${i}`, 0)),
          candidate('known', 65, { known: true }),
        ],
        { slowStartUntil: at(60) },
      );
      expect(timeline(admitted)).toEqual([
        ['n0', 0],
        ['n1', 38],
        ['known', 65],
        ['n2', 76],
        ['n3', 114],
        ['n4', 152],
      ]);
    });
  });

  it('never skips a gap for a queued contact, whatever arrives', () => {
    // Deterministic generator (mulberry32), so a failure can be replayed.
    const generator = (seed: number) => () => {
      seed = (seed + 0x6d2b79f5) | 0;
      let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
    };
    for (let seed = 1; seed <= 300; seed += 1) {
      const random = generator(seed);
      const span = 30 + random() * 600;
      const arrivals = Array.from({ length: 40 }, (_, i) =>
        // At most 18 new contacts: the hourly ceiling has its own test.
        candidate(`c${i}`, Math.floor(random() * span * 1000) / 1000, {
          known: i >= 18 || random() < 0.3,
        }),
      );
      const admitted = simulate(
        new WahaReplyPacingPolicy(readWahaPacingConfig({}), random),
        arrivals,
        random() < 0.5 ? { slowStartUntil: at(random() * span) } : {},
      );

      expect(admitted).toHaveLength(40);
      const violations: string[] = [];
      admitted.forEach((entry, index) => {
        const start = Math.round(entry.at * 1000);
        const sinceMs = (previous: { at: number }) =>
          start - Math.round(previous.at * 1000);
        const earlier = admitted.slice(0, index);
        if (entry.held && earlier.some((e) => sinceMs(e) < e.gapMs)) {
          violations.push(`${entry.id} skipped a gap`);
        }
        if (
          entry.immediate &&
          earlier.filter((e) => e.immediate && sinceMs(e) < 60_000).length >= 3
        ) {
          violations.push(`${entry.id} is a fourth immediate start`);
        }
      });
      expect(violations, `seed ${seed}`).toEqual([]);
    }
  });

  it('never starts more than twenty new contacts per rolling hour', () => {
    const admitted = simulate(
      policy,
      Array.from({ length: 45 }, (_, i) =>
        candidate(`c${String(i).padStart(2, '0')}`, 0),
      ),
    );
    expect(admitted).toHaveLength(45);
    for (const { at: start } of admitted) {
      expect(
        admitted.filter((a) => a.at >= start && a.at < start + 3600).length,
      ).toBeLessThanOrEqual(20);
    }
    // The 21st waits until the first one leaves the window.
    expect(admitted[20]!.at).toBe(3600);
  });

  it('lets known contacts and already counted ones pass a full ceiling', () => {
    const starts: PacingStart[] = Array.from({ length: 20 }, (_, i) => ({
      externalIdentityId: `identity-${i}`,
      occurredAt: at(-600),
      firstContact: true,
      immediate: false,
      gapMs: 0,
    }));
    const decide = (candidates: PacingCandidate[], capped = false) =>
      policy.admit({
        now: at(0),
        candidates,
        starts,
        knownStreak: 0,
        slowStartUntil: null,
        newContactsCapped: capped,
      });

    expect(decide([candidate('fresh', 0)])).toEqual({
      kind: 'wait',
      until: at(3000),
    });
    expect(decide([candidate('7', 0)])).toMatchObject({ candidateId: '7' });
    expect(
      decide([candidate('fresh', 0), candidate('k', 1, { known: true })]),
    ).toMatchObject({ candidateId: 'k', firstContact: false });
  });

  it('holds first contacts under a provider cap until there is evidence', () => {
    const decide = (candidates: PacingCandidate[]) =>
      policy.admit({
        now: at(0),
        candidates,
        starts: [],
        knownStreak: 3,
        slowStartUntil: null,
        newContactsCapped: true,
      });
    expect(decide([candidate('fresh', 0)])).toEqual({
      kind: 'wait',
      until: null,
    });
    expect(
      decide([candidate('fresh', 0), candidate('k', 1, { known: true })]),
    ).toMatchObject({ candidateId: 'k' });
  });

  it('reads optional overrides and rejects invalid ones at startup', () => {
    expect(readWahaPacingConfig({ WAHA_PACING_BURST: '5' }).BURST).toBe(5);
    expect(readWahaPacingConfig({ WAHA_PACING_BURST: ' ' }).BURST).toBe(3);
    for (const env of [
      { WAHA_PACING_BURST: '0' },
      { WAHA_PACING_BURST: '1.5' },
      { WAHA_PACING_NEW_LIMIT: '-1' },
      { WAHA_PACING_NEW_GAP_MIN_SECONDS: '50' },
      { WAHA_PACING_SLOW_START_BURST: '4' },
    ]) {
      expect(() => readWahaPacingConfig(env)).toThrow(/WAHA_PACING_/);
    }
  });

  it('takes the slow-start window from the deployment profile', () => {
    expect(new WahaReplyPacingPolicy().slowStartMs).toBe(60_000);
    expect(
      new WahaReplyPacingPolicy(
        readWahaPacingConfig({ WAHA_PACING_SLOW_START_SECONDS: '90' }),
      ).slowStartMs,
    ).toBe(90_000);
  });
});
