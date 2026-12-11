import { describe, expect, it, vi } from 'vitest';
import { ModelTransientFailure, RunModelRetry } from './model-port.js';
import { resolveAgentProfile } from './model-profile.js';

const profile = resolveAgentProfile({
  provider: 'fake',
  model: 'scripted-v1',
  profile: 'direct',
});

describe('RunModelRetry', () => {
  it('permits one retry per execution, not one per model turn', async () => {
    const interpret = vi
      .fn()
      .mockRejectedValueOnce(new ModelTransientFailure('unavailable'))
      .mockResolvedValueOnce({ kind: 'reply' })
      .mockRejectedValueOnce(new ModelTransientFailure('rate_limited'));
    const model = new RunModelRetry({ interpret });
    const signal = new AbortController().signal;
    await expect(model.interpret(profile, signal)).resolves.toEqual({
      kind: 'reply',
    });
    await expect(model.interpret(profile, signal)).rejects.toMatchObject({
      code: 'rate_limited',
    });
    expect(interpret).toHaveBeenCalledTimes(3);
    expect(interpret).toHaveBeenNthCalledWith(2, profile, signal);
  });

  it('does not retry an unknown error or an aborted execution', async () => {
    const abort = new AbortController();
    const interpret = vi
      .fn()
      .mockRejectedValueOnce(new Error('not classified as transient'))
      .mockImplementationOnce(() => {
        abort.abort();
        throw new ModelTransientFailure('unavailable');
      });
    const model = new RunModelRetry({ interpret });
    await expect(model.interpret(profile, abort.signal)).rejects.toThrow(
      'not classified',
    );
    await expect(model.interpret(profile, abort.signal)).rejects.toHaveProperty(
      'name',
      'AbortError',
    );
    await expect(model.interpret(profile, abort.signal)).rejects.toHaveProperty(
      'name',
      'AbortError',
    );
    expect(interpret).toHaveBeenCalledTimes(2);
  });
});
