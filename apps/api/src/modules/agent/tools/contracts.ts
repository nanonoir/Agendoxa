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

export type ResourceSelection =
  | { readonly mode: 'ANY' }
  | { readonly mode: 'SPECIFIC'; readonly resourceId: Uuid };

export interface SlotSelection {
  readonly serviceId: Uuid;
  readonly resource: ResourceSelection;
  readonly startAt: Instant;
}

export interface FindFreeSlotsInput {
  readonly serviceId: Uuid;
  readonly resource: ResourceSelection;
  readonly from: LocalDate;
  readonly to: LocalDate;
}

export interface FreeSlotItem {
  readonly selection: SlotSelection;
  readonly endAt: Instant;
  readonly price: Money;
}

export interface FindFreeSlotsOutput {
  readonly items: readonly FreeSlotItem[];
}

export type CustomerBookingStatus =
  'HOLD' | 'PENDING_PAYMENT_REVIEW' | 'CONFIRMED';

export interface CustomerBooking {
  readonly id: Uuid;
  readonly serviceName: string;
  readonly resourceName: string;
  readonly startAt: Instant;
  readonly endAt: Instant;
  readonly attendeeName?: string;
  readonly status: CustomerBookingStatus;
}

export interface ListOwnBookingsOutput {
  readonly items: readonly CustomerBooking[];
}

export interface ToolInputs {
  readonly getBusinessInformation: Record<string, never>;
  readonly listServices: Record<string, never>;
  readonly findFreeSlots: FindFreeSlotsInput;
  readonly listOwnBookings: Record<string, never>;
}

export interface ToolOutputs {
  readonly getBusinessInformation: BusinessInformationOutput;
  readonly listServices: ListServicesOutput;
  readonly findFreeSlots: FindFreeSlotsOutput;
  readonly listOwnBookings: ListOwnBookingsOutput;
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
