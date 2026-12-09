import type {
  CustomerContext,
  Instant,
  Uuid,
} from '../contracts/conversation-runtime.js';

export type Money = string;
export type LocalDate = string;

/** Closed refusal categories aligned with CON-02 §5 and CON-03 §2. */
export type RefusalCode =
  | 'validation'
  | 'unauthorized'
  | 'forbidden'
  | 'not_found'
  | 'conflict'
  | 'rule_violation'
  | 'external_dependency'
  | 'internal';

export interface Refusal {
  readonly code: RefusalCode;
  readonly reason?: string;
  readonly requestId: Uuid;
}

export type ToolResult<T> =
  | { readonly kind: 'ok'; readonly value: T }
  | { readonly kind: 'refused'; readonly error: Refusal };

/** Trusted backend context injected outside model-visible arguments (D2A, C1A). */
export interface OperationContext {
  readonly customer: CustomerContext;
  readonly requestId: Uuid;
  readonly operationId?: Uuid;
}

export type ConnectionResourceScope =
  | { readonly kind: 'GENERAL' }
  | { readonly kind: 'RESTRICTED'; readonly resourceIds: readonly Uuid[] };

/** Trusted context enriched with freshly resolved connection authority (C2A). */
export interface AuthorizedToolContext {
  readonly customer: CustomerContext;
  readonly scope: ConnectionResourceScope;
  readonly requestId: Uuid;
  readonly operationId?: Uuid;
}

export interface BusinessInformationOutput {
  readonly name: string;
  readonly timezone: string;
  readonly informationalHours: readonly string[];
  readonly whatsappLink?: string;
}

export interface PublicServiceItem {
  readonly id: Uuid;
  readonly name: string;
  readonly durationMinutes: number;
  readonly price: Money;
}

export interface ListServicesOutput {
  readonly items: readonly PublicServiceItem[];
}

export interface ToolInputs {
  readonly getBusinessInformation: Record<string, never>;
  readonly listServices: Record<string, never>;
}

export interface ToolOutputs {
  readonly getBusinessInformation: BusinessInformationOutput;
  readonly listServices: ListServicesOutput;
}

export type EnabledToolName = keyof ToolInputs;

export type ToolProposal = {
  readonly [K in EnabledToolName]: {
    readonly name: K;
    readonly arguments: ToolInputs[K];
  };
}[EnabledToolName];

export type ToolExecutionOutcome =
  | {
      readonly [K in EnabledToolName]: {
        readonly kind: 'ok';
        readonly tool: K;
        readonly value: ToolOutputs[K];
      };
    }[EnabledToolName]
  | {
      readonly kind: 'refused';
      readonly tool?: EnabledToolName;
      readonly error: Refusal;
    };

/** Customer-safe projected outcome carried to ArtifactProducer and state. */
export type DraftToolOutcome =
  | {
      readonly [K in EnabledToolName]: {
        readonly kind: 'ok';
        readonly tool: K;
        readonly value: ToolOutputs[K];
      };
    }[EnabledToolName]
  | {
      readonly kind: 'refused';
      readonly tool: EnabledToolName;
      readonly code: RefusalCode;
      readonly reason?: string;
    };

export interface CustomerToolExecutor {
  execute<K extends EnabledToolName>(
    name: K,
    input: unknown,
    context: OperationContext,
    signal?: AbortSignal,
  ): Promise<ToolResult<ToolOutputs[K]>>;
  executeProposal(
    proposal: unknown,
    context: OperationContext,
    signal?: AbortSignal,
  ): Promise<ToolExecutionOutcome>;
}

export type { CustomerContext, Instant, Uuid };
