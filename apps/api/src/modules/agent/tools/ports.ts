import type {
  AcquiredHold,
  AuthorizedToolContext,
  BusinessInformationOutput,
  CancelOwnBookingInput,
  CancelOwnBookingOutput,
  ConfirmHoldWithoutDepositInput,
  ConfirmHoldWithoutDepositOutput,
  CreateHoldInput,
  FindFreeSlotsInput,
  FindFreeSlotsOutput,
  ListOwnBookingsOutput,
  ListServicesOutput,
  MutatingToolName,
  OperationAdmissionIdentity,
  OperationContext,
  PrepareCustomerActionInput,
  PrepareCustomerActionOutput,
  RescheduleOwnBookingInput,
  RescheduleOwnBookingOutput,
  ToolResult,
  Uuid,
} from './contracts.js';

export const BUSINESS_INFORMATION_READ_PORT = Symbol(
  'BUSINESS_INFORMATION_READ_PORT',
);
export const SERVICE_CATALOG_READ_PORT = Symbol('SERVICE_CATALOG_READ_PORT');
export const AVAILABILITY_READ_PORT = Symbol('AVAILABILITY_READ_PORT');
export const OWN_BOOKINGS_READ_PORT = Symbol('OWN_BOOKINGS_READ_PORT');
export const CUSTOMER_ACTION_PREPARATION_PORT = Symbol(
  'CUSTOMER_ACTION_PREPARATION_PORT',
);
export const BOOKING_MUTATIONS_PORT = Symbol('BOOKING_MUTATIONS_PORT');
export const OPERATION_RECOVERY_PORT = Symbol('OPERATION_RECOVERY_PORT');

/** Narrow outbound port owned by agent for public business info reads (D5A). */
export interface BusinessInformationReadPort {
  getBusinessInformation(
    context: AuthorizedToolContext,
    signal?: AbortSignal,
  ): Promise<ToolResult<BusinessInformationOutput>>;
}

/** Narrow outbound port owned by agent for scoped service catalog reads (D5A). */
export interface ServiceCatalogReadPort {
  listServices(
    context: AuthorizedToolContext,
    signal?: AbortSignal,
  ): Promise<ToolResult<ListServicesOutput>>;
}

/** Narrow outbound port owned by agent for scoped availability reads (D5A). */
export interface AvailabilityReadPort {
  findFreeSlots(
    context: AuthorizedToolContext,
    input: FindFreeSlotsInput,
    signal?: AbortSignal,
  ): Promise<ToolResult<FindFreeSlotsOutput>>;
}

/** Narrow outbound port owned by agent for requester-owned booking reads (D5A). */
export interface OwnBookingsReadPort {
  listOwnBookings(
    context: AuthorizedToolContext,
    signal?: AbortSignal,
  ): Promise<ToolResult<ListOwnBookingsOutput>>;
}

/** Narrow outbound port owned by agent for action preparation (D5A). */
export interface CustomerActionPreparationPort {
  prepareCustomerAction(
    context: AuthorizedToolContext,
    input: PrepareCustomerActionInput,
    signal?: AbortSignal,
  ): Promise<ToolResult<PrepareCustomerActionOutput>>;
}

/** Narrow outbound port owned by agent for booking mutations (D5A). */
export interface BookingMutationsPort {
  createHold?(
    context: AuthorizedToolContext,
    input: CreateHoldInput,
    identity: OperationAdmissionIdentity,
    signal?: AbortSignal,
  ): Promise<ToolResult<AcquiredHold>>;
  confirmHoldWithoutDeposit?(
    context: AuthorizedToolContext,
    input: ConfirmHoldWithoutDepositInput,
    identity: OperationAdmissionIdentity,
    signal?: AbortSignal,
  ): Promise<ToolResult<ConfirmHoldWithoutDepositOutput>>;
  cancelOwnBooking?(
    context: AuthorizedToolContext,
    input: CancelOwnBookingInput,
    identity: OperationAdmissionIdentity,
    signal?: AbortSignal,
  ): Promise<ToolResult<CancelOwnBookingOutput>>;
  rescheduleOwnBooking?(
    context: AuthorizedToolContext,
    input: RescheduleOwnBookingInput,
    identity: OperationAdmissionIdentity,
    signal?: AbortSignal,
  ): Promise<ToolResult<RescheduleOwnBookingOutput>>;
}

export type OperationLookupResult =
  | { readonly kind: 'operation_id_conflict' }
  | { readonly kind: 'none' }
  | {
      readonly kind: 'recorded';
      readonly inputFingerprint: string;
      readonly result: ToolResult<unknown>;
    }
  | {
      readonly kind: 'uncertain';
      readonly inputFingerprint: string;
    }
  | { readonly kind: 'retention_expired' };

export type OperationReconciliationResult =
  | { readonly kind: 'resolved'; readonly result: ToolResult<unknown> }
  | { readonly kind: 'unresolved' }
  | { readonly kind: 'retention_expired' };

/** Domain-backed operation lookup and reconciliation port (D3A, D5A). */
export interface OperationRecoveryPort {
  lookup(
    context: OperationContext,
    tool: MutatingToolName,
    operationId: Uuid,
    signal?: AbortSignal,
  ): Promise<OperationLookupResult>;
  reconcile(
    context: OperationContext,
    tool: MutatingToolName,
    operationId: Uuid,
    inputFingerprint: string,
    signal?: AbortSignal,
  ): Promise<OperationReconciliationResult>;
}

export interface CustomerToolPorts {
  readonly businessInformation?: BusinessInformationReadPort;
  readonly serviceCatalog?: ServiceCatalogReadPort;
  readonly availability?: AvailabilityReadPort;
  readonly ownBookings?: OwnBookingsReadPort;
  readonly actionPreparation?: CustomerActionPreparationPort;
  readonly bookingMutations?: BookingMutationsPort;
  readonly operationRecovery?: OperationRecoveryPort;
}
