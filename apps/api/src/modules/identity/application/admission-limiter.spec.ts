import { performance } from 'node:perf_hooks';
import { describe, expect, it, vi } from 'vitest';
import {
  AdmissionLimiter,
  type AdmissionOutcome,
  type AdmissionPolicy,
  type AdmissionResult,
} from './admission-limiter.js';

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const START = Date.UTC(2026, 0, 1);
const LOGIN = 'ada@example.com';

function open(maxKeys = 8, maxInflight = 8, maxWaitMs = 1_000) {
  const state = { ms: START };
  const limiter = new AdmissionLimiter(
    { now: () => new Date(state.ms) },
    maxKeys,
    maxInflight,
    maxWaitMs,
  );
  const run = (
    policy: AdmissionPolicy,
    key: string,
    outcome: AdmissionOutcome = 'failure',
  ) =>
    limiter.run(policy, key, () =>
      Promise.resolve({ outcome, value: outcome }),
    );
  return { state, limiter, run };
}

type Env = ReturnType<typeof open>;
type Ok = Extract<AdmissionResult<AdmissionOutcome>, { kind: 'ok' }>;

function throttled(retryAfterSeconds: number) {
  return { kind: 'throttled' as const, retryAfterSeconds };
}

const unavailable = { kind: 'unavailable' as const };
const succeeded = {
  kind: 'ok' as const,
  value: 'success' as const,
  incident: null,
};

async function admitted(
  env: Env,
  policy: AdmissionPolicy,
  key: string,
  outcome: AdmissionOutcome = 'failure',
): Promise<Ok> {
  const result = await env.run(policy, key, outcome);
  expect(result.kind).toBe('ok');
  if (result.kind !== 'ok') throw new Error('admission rejected');
  return result;
}

async function repeat(
  env: Env,
  policy: AdmissionPolicy,
  key: string,
  count: number,
) {
  for (let index = 0; index < count; index += 1) {
    expect((await admitted(env, policy, key)).incident).toBeNull();
  }
}

function hold(env: Env, policy: AdmissionPolicy, key: string) {
  let release: () => void = () => undefined;
  let entered: () => void = () => undefined;
  const opened = new Promise<void>((resolve) => {
    entered = resolve;
  });
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const running = env.limiter.run(policy, key, () => {
    entered();
    return gate.then(() => ({
      outcome: 'failure' as const,
      value: 'failure' as const,
    }));
  });
  return { opened, release: () => release(), running };
}

describe('AdmissionLimiter', () => {
  it('steps login tiers, Retry-After, both resets, and an incident only at 30', async () => {
    const env = open();
    const tiers = [
      { at: START, retry: 300, incident: false },
      { at: START + 5 * MINUTE, retry: 900, incident: false },
      { at: START + 20 * MINUTE, retry: 1800, incident: true },
      { at: START + 50 * MINUTE, retry: 3600, incident: false },
      { at: START + 110 * MINUTE, retry: 3600, incident: false },
    ];
    let episode: string | undefined;
    for (const tier of tiers) {
      env.state.ms = tier.at;
      await repeat(env, 'login', LOGIN, 9);
      const hit = await admitted(env, 'login', LOGIN);
      if (tier.incident) {
        expect(hit.incident?.key).toBe(LOGIN);
        expect(hit.incident?.episodeId).toMatch(/^[0-9a-f]{32}$/);
        episode = hit.incident?.episodeId;
      } else {
        expect(hit.incident).toBeNull();
      }
      expect(await env.run('login', LOGIN)).toEqual(throttled(tier.retry));
      expect(await env.run('login', LOGIN)).toEqual(throttled(tier.retry));
      if (tier.at !== START) continue;
      env.state.ms = START + 5 * MINUTE - 1;
      expect(await env.run('login', LOGIN)).toEqual(throttled(1));
      env.state.ms = START + MINUTE;
      expect(await env.run('login', LOGIN)).toEqual(throttled(240));
      expect(await env.run('login', LOGIN)).toEqual(throttled(240));
    }

    const neutral = open();
    await repeat(neutral, 'login', LOGIN, 8);
    expect(
      (await admitted(neutral, 'login', LOGIN, 'neutral')).incident,
    ).toBeNull();
    await repeat(neutral, 'login', LOGIN, 1);
    expect((await admitted(neutral, 'login', LOGIN)).incident).toBeNull();
    expect(await neutral.run('login', LOGIN)).toEqual(throttled(300));

    const success = open();
    await repeat(success, 'login', LOGIN, 9);
    expect(await success.run('login', LOGIN, 'success')).toEqual(succeeded);
    await repeat(success, 'login', LOGIN, 9);
    expect((await admitted(success, 'login', LOGIN)).incident).toBeNull();
    expect(await success.run('login', LOGIN)).toEqual(throttled(300));

    const early = open();
    await repeat(early, 'login', LOGIN, 9);
    early.state.ms += DAY - 1;
    expect((await admitted(early, 'login', LOGIN)).incident).toBeNull();
    expect(await early.run('login', LOGIN)).toEqual(throttled(300));

    const day = open();
    await repeat(day, 'login', LOGIN, 10);
    day.state.ms += DAY;
    await repeat(day, 'login', LOGIN, 9);
    expect((await admitted(day, 'login', LOGIN)).incident).toBeNull();
    expect(await day.run('login', LOGIN)).toEqual(throttled(300));

    env.state.ms = START + 170 * MINUTE;
    expect(await env.run('login', LOGIN, 'success')).toEqual(succeeded);
    const resumed = env.state.ms;
    for (const at of [resumed, resumed + 5 * MINUTE]) {
      env.state.ms = at;
      await repeat(env, 'login', LOGIN, 10);
    }
    env.state.ms += 15 * MINUTE;
    await repeat(env, 'login', LOGIN, 9);
    const again = await admitted(env, 'login', LOGIN);
    expect(again.incident?.key).toBe(LOGIN);
    expect(again.incident?.episodeId).toMatch(/^[0-9a-f]{32}$/);
    expect(again.incident?.episodeId).not.toBe(episode);
    expect(await env.run('login', LOGIN)).toEqual(throttled(1800));
  });

  it('resets reauthentication on success, cooldown and 24h apart from login', async () => {
    const env = open();
    await repeat(env, 'login', 'user-1', 10);
    expect(await env.run('login', 'user-1')).toEqual(throttled(300));
    await repeat(env, 'reauth', 'user-1', 4);
    expect((await admitted(env, 'reauth', 'user-1')).incident).toBeNull();
    expect(await env.run('reauth', 'user-1')).toEqual(throttled(300));
    expect(await env.run('reauth', 'user-1')).toEqual(throttled(300));
    env.state.ms = START + MINUTE;
    expect(await env.run('reauth', 'user-1')).toEqual(throttled(240));
    expect(await env.run('login', 'user-1')).toEqual(throttled(240));
    expect((await admitted(env, 'reauth', 'user-2')).incident).toBeNull();

    env.state.ms = START + 5 * MINUTE;
    await repeat(env, 'reauth', 'user-1', 4);
    expect((await admitted(env, 'reauth', 'user-1')).incident).toBeNull();
    expect(await env.run('reauth', 'user-1')).toEqual(throttled(300));
    await repeat(env, 'login', 'user-1', 9);
    expect((await admitted(env, 'login', 'user-1')).incident).toBeNull();
    expect(await env.run('login', 'user-1')).toEqual(throttled(900));
    expect(await env.run('reauth', 'user-1')).toEqual(throttled(300));

    env.state.ms += 5 * MINUTE;
    await repeat(env, 'reauth', 'user-1', 4);
    expect(await env.run('reauth', 'user-1', 'success')).toEqual(succeeded);
    await repeat(env, 'reauth', 'user-1', 4);
    expect((await admitted(env, 'reauth', 'user-1')).incident).toBeNull();
    expect(await env.run('reauth', 'user-1')).toEqual(throttled(300));

    await repeat(env, 'reauth', 'user-3', 4);
    const partial = env.state.ms;
    env.state.ms = partial + DAY - 1;
    expect((await admitted(env, 'reauth', 'user-3')).incident).toBeNull();
    expect(await env.run('reauth', 'user-3')).toEqual(throttled(300));
    env.state.ms = partial + DAY;
    await repeat(env, 'reauth', 'fresh', 4);
    env.state.ms += DAY;
    await repeat(env, 'reauth', 'fresh', 4);
    expect((await admitted(env, 'reauth', 'fresh')).incident).toBeNull();
    expect(await env.run('reauth', 'fresh')).toEqual(throttled(300));
  });

  it('serializes one key so concurrent failures cannot pass the threshold', async () => {
    const env = open();
    await repeat(env, 'login', LOGIN, 9);
    let calls = 0;
    let release: () => void = () => undefined;
    let entered: () => void = () => undefined;
    const opened = new Promise<void>((resolve) => {
      entered = resolve;
    });
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const task = () => {
      calls += 1;
      entered();
      return gate.then(() => ({
        outcome: 'failure' as const,
        value: 'failure' as const,
      }));
    };
    const pending = Promise.all([
      env.limiter.run('login', LOGIN, task),
      env.limiter.run('login', LOGIN, task),
      env.limiter.run('login', LOGIN, task),
    ]);
    await opened;
    expect(calls).toBe(1);
    release();
    expect(await pending).toEqual([
      { kind: 'ok', value: 'failure', incident: null },
      throttled(300),
      throttled(300),
    ]);
    expect(calls).toBe(1);

    const broken = open();
    await expect(
      broken.limiter.run('reauth', 'user-1', () =>
        Promise.reject(new Error('compare')),
      ),
    ).rejects.toThrow('compare');
    await repeat(broken, 'reauth', 'user-1', 4);
    expect((await admitted(broken, 'reauth', 'user-1')).incident).toBeNull();
    expect(await broken.run('reauth', 'user-1')).toEqual(throttled(300));
  });

  it.each(['timer', 'handoff'])('expires via %s', async (path) => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const clock = vi.spyOn(performance, 'now').mockReturnValue(0);
    try {
      const env = open(8, path === 'timer' ? 2 : 4, 20);
      await repeat(env, 'login', LOGIN, 8);
      const head = hold(env, 'login', LOGIN);
      await head.opened;
      const verify = vi.fn(() =>
        Promise.resolve({ outcome: 'failure' as const, value: 'failure' }),
      );
      const expired = env.limiter.run('login', LOGIN, verify);
      if (path === 'timer') {
        expect(await env.run('login', 'other@example.com')).toEqual(
          unavailable,
        );
        clock.mockReturnValue(20);
        await vi.advanceTimersByTimeAsync(20);
        expect(await expired).toEqual(unavailable);
        expect(await env.run('login', 'other@example.com', 'success')).toEqual(
          succeeded,
        );
        const next = env.limiter.run('login', LOGIN, verify);
        await Promise.resolve();
        expect(verify).not.toHaveBeenCalled();
        head.release();
        expect(await next).toMatchObject({ kind: 'ok' });
      } else {
        clock.mockReturnValue(10);
        const order: string[] = [];
        const live = ['first', 'second'].map((value) =>
          env.limiter.run('login', LOGIN, () => {
            order.push(value);
            return Promise.resolve({ outcome: 'neutral', value });
          }),
        );
        clock.mockReturnValue(20);
        head.release();
        expect(await expired).toEqual(unavailable);
        expect(verify).not.toHaveBeenCalled();
        await Promise.all(live);
        expect(order).toEqual(['first', 'second']);
        expect(await env.run('login', LOGIN)).toMatchObject({ kind: 'ok' });
      }
      await head.running;
      expect(await env.run('login', LOGIN)).toEqual(throttled(300));
    } finally {
      clock.mockRestore();
      vi.useRealTimers();
    }
  });

  it('saturates key and inflight caps separately and keeps live blocks', async () => {
    const held = open(4, 1);
    await repeat(held, 'login', LOGIN, 10);
    expect(await held.run('login', LOGIN)).toEqual(throttled(300));
    const inflight = hold(held, 'reauth', 'user-1');
    await inflight.opened;
    const started = Date.now();
    expect(await held.run('login', LOGIN)).toEqual(throttled(300));
    expect(await held.run('login', 'other@example.com')).toEqual(unavailable);
    expect(Date.now() - started).toBeLessThan(200);
    inflight.release();
    expect(await inflight.running).toEqual({
      kind: 'ok',
      value: 'failure',
      incident: null,
    });
    expect(await held.run('login', LOGIN)).toEqual(throttled(300));
    expect(
      (await admitted(held, 'login', 'other@example.com')).incident,
    ).toBeNull();

    const keys = open(1, 8);
    await repeat(keys, 'login', LOGIN, 9);
    expect(await keys.run('reauth', 'user-1')).toEqual(unavailable);
    expect(await keys.run('login', LOGIN, 'success')).toEqual(succeeded);
    expect((await admitted(keys, 'reauth', 'user-1')).incident).toBeNull();

    const blocked = open(1, 8);
    await repeat(blocked, 'login', LOGIN, 10);
    expect(await blocked.run('login', 'b@example.com')).toEqual(unavailable);
    blocked.state.ms += MINUTE;
    expect(await blocked.run('login', LOGIN)).toEqual(throttled(240));
    expect(await blocked.run('login', 'b@example.com')).toEqual(unavailable);
    blocked.state.ms += 4 * MINUTE;
    expect(await blocked.run('login', 'b@example.com')).toEqual(unavailable);
    expect((await admitted(blocked, 'login', LOGIN)).incident).toBeNull();
    blocked.state.ms += DAY;
    expect(
      (await admitted(blocked, 'login', 'b@example.com')).incident,
    ).toBeNull();

    const cooled = open(1, 8);
    await repeat(cooled, 'reauth', 'user-1', 5);
    expect(await cooled.run('reauth', 'user-2')).toEqual(unavailable);
    cooled.state.ms += 5 * MINUTE;
    expect((await admitted(cooled, 'reauth', 'user-2')).incident).toBeNull();
  });
});
