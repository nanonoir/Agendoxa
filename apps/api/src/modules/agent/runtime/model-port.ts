import { setTimeout } from 'node:timers/promises';
import type {
  DraftToolOutcome,
  EnabledToolName,
  SlotSelection,
} from '../tools/contracts.js';
import type { AgentBusinessContext } from './business-clock.js';
import type {
  AgentCustomerProfile,
  AgentDirectory,
  ModelHistoryMessage,
} from './history-budget.js';
import type { ChangeSelection } from './booking-change-dialogue.js';
import type { ResolvedProfile } from './model-profile.js';
import type {
  BookingMemory,
  PendingChoice,
  ProviderFailure,
  ReaskNotice,
} from './runtime-state.js';

export type HandoffRequest =
  'human_requested' | 'deletion_requested' | 'monetary_consequence';

/** What the customer named and the backend could not match to a reference. */
export type UnresolvedReference =
  | 'service_not_found'
  | 'option_not_offered'
  | 'booking_not_selected'
  | 'nothing_to_confirm';

export type ModelTurn =
  /**
   * `discardPending` drops offered options after a refusal or topic change.
   * `text` is wording only: the backend renders results, and lists `offer`
   * itself after checking it against the slots found in this run.
   */
  | {
      readonly kind: 'reply';
      readonly discardPending?: boolean;
      readonly text?: string;
      readonly offer?: readonly SlotSelection[];
      /** `text` is the whole message and already names every offered slot. */
      readonly complete?: boolean;
      /** `text` is the backend's contingency for this question or limit. */
      readonly clarify?: Clarification;
      readonly preferredTime?: string;
      /** Asked in this reply, so the answer can be resolved by the backend. */
      readonly choice?: PendingChoice;
      /** The appointments this reply is about; drops any older pending one. */
      readonly changing?: ChangeSelection;
    }
  /** Spends one tool call without executing anything, and feeds back. */
  | {
      readonly kind: 'unresolved';
      readonly tool: EnabledToolName;
      readonly reason: UnresolvedReference;
    }
  | {
      readonly kind: 'proposal';
      readonly proposal: unknown;
      /** Said before what the backend writes for this proposal. */
      readonly notice?: ReaskNotice;
    }
  | { readonly kind: 'handoff'; readonly cause: HandoffRequest };

/**
 * A question or limit the backend settled, for the model to word (DA-04).
 * The wording may mention only these verified times, local dates and
 * professionals, and must keep every option by name.
 */
export interface Clarification {
  readonly facts: readonly string[];
  readonly task: string;
  readonly times?: readonly string[];
  readonly dates?: readonly string[];
  readonly names?: readonly string[];
  readonly options?: readonly string[];
}

/** Backend-owned context for one reasoning step. Carries no authority. */
export interface ModelInput {
  readonly toolCalls: number;
  readonly toolOutcome: DraftToolOutcome | null;
  readonly booking: BookingMemory;
  readonly history: readonly ModelHistoryMessage[];
  readonly business?: AgentBusinessContext;
  /** Authorized names used to resolve references; not shown as an answer. */
  readonly directory?: AgentDirectory;
  readonly customer?: AgentCustomerProfile;
}

/**
 * The final wording step (DA-04): the same model, no tools, the recent
 * conversation as untrusted context, and only backend-verified facts.
 */
export interface ComposeRequest {
  /** Verified facts, already in customer-facing Spanish. */
  readonly facts: readonly string[];
  /** What the message must communicate. */
  readonly task: string;
  readonly history: readonly ModelHistoryMessage[];
  readonly business?: string;
}

export type ComposeReply = (
  request: ComposeRequest,
  signal: AbortSignal,
) => Promise<string>;

/** Provider output is a proposal, never authority to execute a tool. */
export interface ModelPort {
  readonly composeReply?: ComposeReply;
  interpret(
    profile: ResolvedProfile,
    signal: AbortSignal,
    input?: ModelInput,
  ): Promise<ModelTurn>;
  /** The last provider failure of this run, once. */
  takeFailure?(): ProviderFailure | null;
}

type TransientModelError = 'unavailable' | 'rate_limited' | 'malformed_output';

/** No call was made, and retrying this run cannot change that. */
export class ModelNotCalled extends Error {
  constructor(
    readonly code: 'budget_exhausted' | 'not_eligible' | 'not_configured',
  ) {
    super(code);
    this.name = 'ModelNotCalled';
  }
}

/** Adapter-normalized errors only; never includes provider payloads. */
export class ModelTransientFailure extends Error {
  constructor(
    readonly code: TransientModelError,
    readonly options: {
      /** Safe turn to use when no attempt is left. */
      readonly fallback?: ModelTurn;
      readonly retryAfterMs?: number;
    } = {},
  ) {
    super(code);
    this.name = 'ModelTransientFailure';
  }
}

/** A longer provider wait does not fit the run. */
const MAX_RETRY_WAIT_MS = 5_000;

/**
 * One instance per execution, not per model call. The caller must persist any
 * spent allowance if it chooses to recover model work across a restart.
 * Each attempt is still subject to the model admission and cost decorators.
 */
export class RunModelRetry implements ModelPort {
  private used = false;
  private failure: ProviderFailure | null = null;

  constructor(
    private readonly model: ModelPort,
    private readonly options: {
      readonly maxRetries?: number;
      readonly onRetry?: () => void;
    } = {},
    readonly composeReply?: ComposeReply,
  ) {}

  takeFailure(): ProviderFailure | null {
    const { failure } = this;
    this.failure = null;
    return failure;
  }

  private note({ code, options }: ModelTransientFailure): void {
    this.failure = { code, retryAfterMs: options.retryAfterMs ?? null };
  }

  async interpret(
    profile: ResolvedProfile,
    signal: AbortSignal,
    ...input: [input?: ModelInput]
  ): Promise<ModelTurn> {
    signal.throwIfAborted();
    try {
      return await this.model.interpret(profile, signal, ...input);
    } catch (error) {
      if (!(error instanceof ModelTransientFailure)) throw error;
      this.note(error);
      const { fallback, retryAfterMs = 0 } = error.options;
      if (
        this.used ||
        this.options.maxRetries === 0 ||
        retryAfterMs > MAX_RETRY_WAIT_MS
      ) {
        if (fallback) return fallback;
        throw error;
      }
      signal.throwIfAborted();
      this.used = true;
      if (retryAfterMs > 0) await setTimeout(retryAfterMs, null, { signal });
      this.options.onRetry?.();
      try {
        return await this.model.interpret(profile, signal, ...input);
      } catch (again) {
        if (again instanceof ModelTransientFailure) this.note(again);
        const safe =
          again instanceof ModelTransientFailure
            ? (again.options.fallback ?? fallback)
            : undefined;
        if (safe) return safe;
        throw again;
      }
    }
  }
}
