import type { EffectiveBookingPolicy } from '@agendoxa/shared';
import type { TransactionScope } from '../../../platform/transactions/transaction-runner.js';
import type {
  ServiceResourceCompatibilityResult,
  ServiceResourceSelection,
} from './service-resource-compatibility.js';

export const EFFECTIVE_BOOKING_POLICY_READER = Symbol(
  'EFFECTIVE_BOOKING_POLICY_READER',
);

export const BOOKED_PAIR_POLICY_READER = Symbol('BOOKED_PAIR_POLICY_READER');

export interface BookedPairPolicyReader {
  /** Only for a booking whose same-tenant service and resource were already resolved. */
  readBookedPair(
    scope: TransactionScope,
    pair: ServiceResourceSelection,
  ): Promise<EffectiveBookingPolicy>;
}

export type EffectiveBookingPolicyResult =
  | { readonly kind: 'found'; readonly policy: EffectiveBookingPolicy }
  | {
      readonly kind: 'selection_rejected';
      readonly reason: Exclude<
        ServiceResourceCompatibilityResult,
        'compatible'
      >;
    };

export interface EffectiveBookingPolicyReader {
  /** Reads a concrete pair under the caller's existing tenant guard. */
  read(
    scope: TransactionScope,
    input: ServiceResourceSelection,
  ): Promise<EffectiveBookingPolicyResult>;
}
