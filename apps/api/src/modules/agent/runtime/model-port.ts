import type { ResolvedProfile } from './model-profile.js';

export type ModelTurn =
  | { readonly kind: 'reply' }
  | { readonly kind: 'proposal'; readonly proposal: unknown };

/** Provider output is a proposal, never authority to execute a tool. */
export interface ModelPort {
  interpret(profile: ResolvedProfile, signal: AbortSignal): Promise<ModelTurn>;
}

type TransientModelError = 'unavailable' | 'rate_limited';

/** Adapter-normalized errors only; never includes provider payloads. */
export class ModelTransientFailure extends Error {
  constructor(readonly code: TransientModelError) {
    super(code);
    this.name = 'ModelTransientFailure';
  }
}

/**
 * One instance per execution, not per model call. The caller must persist any
 * spent allowance if it chooses to recover model work across a restart.
 * Each attempt is still subject to the model admission and cost decorators.
 */
export class RunModelRetry implements ModelPort {
  private used = false;

  constructor(private readonly model: ModelPort) {}

  async interpret(
    profile: ResolvedProfile,
    signal: AbortSignal,
  ): Promise<ModelTurn> {
    signal.throwIfAborted();
    try {
      return await this.model.interpret(profile, signal);
    } catch (error) {
      if (!(error instanceof ModelTransientFailure) || this.used) throw error;
      signal.throwIfAborted();
      this.used = true;
      return this.model.interpret(profile, signal);
    }
  }
}
