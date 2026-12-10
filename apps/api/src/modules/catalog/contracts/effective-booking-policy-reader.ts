import type { EffectiveBookingPolicy } from '@agendoxa/shared';
import type { TransactionScope } from '../../../platform/transactions/transaction-runner.js';
import type {
  ServiceResourceCompatibilityResult,
  ServiceResourceSelection,
} from './service-resource-compatibility.js';

export const EFFECTIVE_BOOKING_POLICY_READER = Symbol(
  'EFFECTIVE_BOOKING_POLICY_READER',
);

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
