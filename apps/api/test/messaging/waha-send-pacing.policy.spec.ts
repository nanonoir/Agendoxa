import { describe, expect, it } from 'vitest';
import {
  readWahaPacingConfig,
  WahaReplyPacingPolicy,
} from '../../src/modules/messaging/adapters/out/waha/waha-reply-pacing.policy.js';

const T0 = Date.parse('2026-01-10T12:00:00.000Z');
const at = (ms: number) => new Date(T0 + ms);
const policy = new WahaReplyPacingPolicy(readWahaPacingConfig({}), () => 0.5);
const base = {
  now: at(0),
  notBefore: null,
  nextSendAt: null,
  externalIdentityId: 'me',
  known: false,
  contacted: [],
};
const others = (count: number) =>
  Array.from({ length: count }, (_, index) => ({
    externalIdentityId: `other-${index}`,
    occurredAt: at(-600_000),
  }));

describe('WAHA send pacing', () => {
  it('types in proportion to the reply, bounded, less the generation', () => {
    expect(policy.typingDelayMs(1, 0)).toBe(3_000);
    expect(policy.typingDelayMs(100, 0)).toBe(6_000);
    expect(policy.typingDelayMs(1_000, 0)).toBe(12_000);
    expect(policy.typingDelayMs(100, 2_000)).toBe(4_000);
    expect(policy.typingDelayMs(100, 9_000)).toBe(0);
  });

  it('samples the gap of the contact just served', () => {
    expect(policy.gapMs(false)).toBe(30_000);
    expect(policy.gapMs(true)).toBe(5_500);
  });

  it('waits for the later of the typing minimum and the reserved spacing', () => {
    expect(
      policy.submit({ ...base, notBefore: at(3_000), nextSendAt: at(9_000) }),
    ).toEqual({ kind: 'wait', until: at(9_000) });
    expect(
      policy.submit({ ...base, notBefore: at(9_000), nextSendAt: at(3_000) }),
    ).toEqual({ kind: 'wait', until: at(9_000) });
    expect(policy.submit({ ...base, nextSendAt: at(0) })).toEqual({
      kind: 'send',
      gapMs: 30_000,
    });
  });

  it('holds only a new contact over the rolling ceiling', () => {
    const contacted = others(20);
    expect(policy.submit({ ...base, contacted })).toEqual({
      kind: 'wait',
      until: at(3_000_000),
    });
    expect(policy.submit({ ...base, contacted, known: true }).kind).toBe(
      'send',
    );
    expect(
      policy.submit({
        ...base,
        contacted: [
          ...others(19),
          { externalIdentityId: 'me', occurredAt: at(-1) },
        ],
      }).kind,
    ).toBe('send');
  });

  it('admits no new contact once manual and phone sends fill the ceiling', () => {
    expect(
      policy.admit({
        now: at(0),
        candidates: [
          {
            id: 'w',
            externalIdentityId: 'me',
            queuedAt: at(0),
            urgentUntil: null,
            regeneration: false,
            known: false,
          },
        ],
        starts: [],
        contacted: others(20),
        knownStreak: 0,
        slowStartUntil: null,
        newContactsCapped: false,
      }),
    ).toEqual({ kind: 'wait', until: at(3_000_000) });
  });

  it('rejects a typing range in the wrong order', () => {
    expect(() =>
      readWahaPacingConfig({ WAHA_PACING_TYPING_MIN_MS: '20000' }),
    ).toThrow('WAHA_PACING_TYPING_MIN_MS');
  });
});
