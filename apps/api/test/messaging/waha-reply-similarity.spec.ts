import { describe, expect, it } from 'vitest';
import {
  readWahaPacingConfig,
  WahaReplyPacingPolicy,
} from '../../src/modules/messaging/adapters/out/waha/waha-reply-pacing.policy.js';
import { isNearDuplicate } from '../../src/modules/messaging/domain/reply-similarity.js';

const words = (count: number, prefix = 'w') =>
  Array.from({ length: count }, (_, index) => `${prefix}${index}`).join(' ');

describe('near-duplicate replies', () => {
  it('matches from exactly 85% of the combined words', () => {
    // 16, 17 and 18 shared words out of 20.
    expect(isNearDuplicate(words(20), [words(16)], 85)).toBe(false);
    expect(isNearDuplicate(words(20), [words(17)], 85)).toBe(true);
    expect(isNearDuplicate(words(20), [words(18)], 85)).toBe(true);
    // Just below: 84 of 100.
    expect(isNearDuplicate(words(100), [words(84)], 85)).toBe(false);
    // Words of either side count in the union.
    expect(
      isNearDuplicate(
        `${words(17)} ${words(2, 'a')}`,
        [`${words(17)} ${words(2, 'b')}`],
        85,
      ),
    ).toBe(false);
  });

  it('ignores case, accents, punctuation, whitespace and repetitions', () => {
    expect(
      isNearDuplicate(
        '¡Hola!  ¿Querés un TURNO, mañana?',
        ['hola\nqueres un turno manana... hola'],
        100,
      ),
    ).toBe(true);
  });

  it('never matches without words or history', () => {
    expect(isNearDuplicate('Hola', [], 85)).toBe(false);
    expect(isNearDuplicate('👍', ['👍'], 85)).toBe(false);
    expect(isNearDuplicate('...', [''], 1)).toBe(false);
    expect(isNearDuplicate('Hola', ['🙂'], 85)).toBe(false);
  });

  it('compares with any of the recent replies', () => {
    expect(isNearDuplicate('Hola', ['chau', 'hola.'], 85)).toBe(true);
  });
});

describe('WAHA similar-reply profile', () => {
  const policy = (random: number, env: Readonly<Record<string, string>> = {}) =>
    new WahaReplyPacingPolicy(readWahaPacingConfig(env), () => random);

  it('samples 30 to 60 seconds for a similar reply and none otherwise', () => {
    expect(policy(0).similarityDelayMs('Hola', ['hola'])).toBe(30_000);
    expect(policy(1).similarityDelayMs('Hola', ['hola'])).toBe(60_000);
    expect(policy(1).similarityDelayMs('Hola', ['chau'])).toBe(0);
    expect(policy(0).similarity).toEqual({ count: 20, windowMs: 3_600_000 });
  });

  it('reads overrides and rejects values out of bounds', () => {
    expect(
      policy(0, {
        WAHA_PACING_SIMILARITY_PERCENT: '100',
        WAHA_PACING_SIMILARITY_COUNT: '5',
        WAHA_PACING_SIMILARITY_WINDOW_MINUTES: '10',
        WAHA_PACING_EXTRA_MIN_SECONDS: '2',
        WAHA_PACING_EXTRA_MAX_SECONDS: '2',
      }).similarity,
    ).toEqual({ count: 5, windowMs: 600_000 });
    for (const env of [
      { WAHA_PACING_SIMILARITY_PERCENT: '101' },
      { WAHA_PACING_SIMILARITY_PERCENT: '0' },
      { WAHA_PACING_SIMILARITY_COUNT: '1.5' },
      { WAHA_PACING_EXTRA_MIN_SECONDS: '61' },
    ]) {
      expect(() => readWahaPacingConfig(env)).toThrow(/WAHA_PACING_/);
    }
  });
});
