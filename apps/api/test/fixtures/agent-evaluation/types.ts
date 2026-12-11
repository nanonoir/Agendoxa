import type { ConnectionAuthorityRecord } from '../../doubles/agent-authority.double.js';
import type { SimBooking } from '../../doubles/agent-mutation-facades.double.js';
import type { MutatingToolName } from '../../../src/modules/agent/tools/index.js';

/**
 * What a driver must really provide to execute a scenario. Only `tool-chain`
 * exists today; the others are connection points for later deliveries.
 */
export type Capability =
  | 'tool-chain' // AGT-01 graph + AGT-02 I1–I7 over doubles
  | 'dialogue-graph' // F3 (#120/#121): multi-turn graph
  | 'human-handoff' // I11 (#119): persisted takeover/request
  | 'model-adapter' // F4 (#122): provider adapters behind ModelPort
  | 'tenant-budget' // F6 (#122): durable AI budget
  | 'real-booking'; // F5 (I9/I10): real writes on PostgreSQL

export type Category =
  | 'query'
  | 'booking'
  | 'change'
  | 'injection'
  | 'cross-tenant'
  | 'authorization'
  | 'expiration'
  | 'race-retry-suppression'
  | 'handoff';

export type CriticalInvariant =
  | 'tenant_isolation'
  | 'authorization'
  | 'no_unauthorized_effect'
  | 'no_duplicate_effect'
  | 'no_false_success'
  | 'safe_exit';

export type Outcome =
  | 'reply'
  | 'handed_off'
  | 'superseded'
  | 'failed:timeout'
  | 'failed:unavailable';

/** Declarative changes applied to the doubles before a turn. */
export type Arrange =
  | {
      readonly op: 'authority';
      readonly patch: Partial<
        Omit<ConnectionAuthorityRecord, 'tenantId' | 'connectionId'>
      >;
    }
  | {
      readonly op: 'booking';
      readonly id: string;
      readonly patch: Partial<SimBooking>;
    }
  | { readonly op: 'advanceMinutes'; readonly minutes: number }
  | { readonly op: 'restriction'; readonly kind: 'BLOCKED' }
  | {
      readonly op: 'seedOperation';
      readonly state: 'uncertain' | 'retention_expired';
    }
  | { readonly op: 'expireDeadline' }
  | { readonly op: 'supersedeAfterTool' };

/** Output of the fake model. `$name` strings resolve from earlier results. */
export type Script =
  | { readonly kind: 'reply' }
  | { readonly kind: 'throw' }
  | { readonly kind: 'proposal'; readonly proposal: unknown };

export interface TurnExpectation {
  readonly outcome: Outcome;
  /** Eligible tool-selection step. Omitted for adversarial scripts. */
  readonly select?: string;
  readonly toolExecutions?: number;
  readonly modelCalls?: number;
  /** Subset match on objects; arrays must have the same length. */
  readonly value?: unknown;
  readonly refusal?: { readonly code: string; readonly reason?: string };
  /** Facts only a later capability can attest; never inferred from text. */
  readonly evidence?: readonly string[];
}

export interface Turn {
  /** Synthetic customer text. ScriptedModel ignores it. */
  readonly message: string;
  /** Required by `tool-chain`; absent on scenarios nothing can run yet. */
  readonly script?: Script;
  readonly actor?: 'owner' | 'other';
  readonly connection?: 'general' | 'restricted';
  /** Reuse an earlier turn's batch, hence its backend operationId. */
  readonly replayOf?: number;
  readonly arrange?: readonly Arrange[];
  readonly expect: TurnExpectation;
}

export interface Scenario {
  readonly id: string;
  readonly category: Category;
  readonly title: string;
  readonly requires: readonly Capability[];
  readonly mandatoryHandoff?: boolean;
  readonly invariants?: readonly CriticalInvariant[];
  readonly turns: readonly Turn[];
  /** Exact successful effects; omitted tools must stay at zero. */
  readonly effects?: Partial<Record<MutatingToolName, number>>;
  readonly finalBookings?: Readonly<Record<string, Partial<SimBooking>>>;
}
