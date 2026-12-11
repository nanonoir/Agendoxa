import type { DraftToolOutcome } from '../tools/contracts.js';
import type { AgentBusinessContext } from './business-clock.js';
import type { ModelHistoryMessage } from './history-budget.js';
import type { ResolvedProfile } from './model-profile.js';
import type { BookingMemory } from './runtime-state.js';

export type HandoffRequest = 'human_requested' | 'deletion_requested';

export type ModelTurn =
  /** `discardPending` drops offered options after a refusal or topic change. */
  | { readonly kind: 'reply'; readonly discardPending?: boolean }
  | { readonly kind: 'proposal'; readonly proposal: unknown }
  | { readonly kind: 'handoff'; readonly cause: HandoffRequest };

/** Backend-owned context for one reasoning step. Carries no authority. */
export interface ModelInput {
  readonly toolCalls: number;
  readonly toolOutcome: DraftToolOutcome | null;
  readonly booking: BookingMemory;
  readonly history: readonly ModelHistoryMessage[];
  readonly business?: AgentBusinessContext;
}

/** Provider output is a proposal, never authority to execute a tool. */
export interface ModelPort {
  interpret(
    profile: ResolvedProfile,
    signal: AbortSignal,
    input?: ModelInput,
  ): Promise<ModelTurn>;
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
    ...input: [input?: ModelInput]
  ): Promise<ModelTurn> {
    signal.throwIfAborted();
    try {
      return await this.model.interpret(profile, signal, ...input);
    } catch (error) {
      if (!(error instanceof ModelTransientFailure) || this.used) throw error;
      signal.throwIfAborted();
      this.used = true;
      return this.model.interpret(profile, signal, ...input);
    }
  }
}
