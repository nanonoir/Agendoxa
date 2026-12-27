import type { TenantContext } from '../../../platform/context/tenant-context.js';

export const AVAILABILITY_READER = Symbol('AVAILABILITY_READER');

export type AvailabilityAuthority =
  | { readonly kind: 'crm'; readonly context: TenantContext }
  | {
      readonly kind: 'whatsapp';
      readonly tenantId: string;
      readonly connectionId: string;
      readonly requesterId: string;
      readonly scope:
        | { readonly kind: 'GENERAL' }
        | {
            readonly kind: 'RESTRICTED';
            readonly resourceIds: readonly string[];
          };
    };

export interface AvailabilityQuery {
  readonly serviceId: string;
  readonly resource:
    | { readonly mode: 'ANY' }
    | { readonly mode: 'SPECIFIC'; readonly resourceId: string };
  readonly from: string;
  readonly to: string;
  /**
   * Counts the slot of this booking as free, to move it. The caller must have
   * verified that the booking belongs to the requester.
   */
  readonly excludeBookingId?: string;
}

export interface AvailableSlot {
  readonly resourceId: string;
  readonly startAt: string;
  readonly endAt: string;
  readonly price: string;
}

export type AvailabilityRefusalReason =
  | 'invalid_query'
  | 'range_too_large'
  | 'not_found'
  | 'inactive_service'
  | 'inactive_resource'
  | 'incompatible_resource';

export type AvailabilityResult =
  | {
      readonly kind: 'found';
      readonly serviceId: string;
      readonly items: readonly AvailableSlot[];
    }
  | { readonly kind: 'refused'; readonly reason: AvailabilityRefusalReason };

export interface AvailabilityReader {
  /** Inbound code supplies verified authority. WhatsApp scope comes from the backend. */
  findFreeSlots(
    authority: AvailabilityAuthority,
    query: AvailabilityQuery,
    signal?: AbortSignal,
  ): Promise<AvailabilityResult>;
}
