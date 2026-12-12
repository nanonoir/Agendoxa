import type {
  BookingPolicy,
  OverridePolicyFields,
  TenantPolicyFields,
} from '@agendoxa/shared';
import type { TransactionScope } from '../../../../platform/transactions/transaction-runner.js';
import type { ServiceResourceSelection } from '../../contracts/service-resource-compatibility.js';
import type { BookingPolicyLayers } from '../../domain/resolve-booking-policy.js';

export interface BookingPolicyRepository {
  read(
    scope: TransactionScope,
    selection: ServiceResourceSelection,
  ): Promise<BookingPolicyLayers>;
}

export type BookingPolicyOverrideTarget = {
  scope: 'SERVICE' | 'RESOURCE';
  id: string;
};

export type BookingPolicyReplacement =
  | { scope: 'TENANT'; fields: TenantPolicyFields }
  | (BookingPolicyOverrideTarget & { fields: OverridePolicyFields });

export interface BookingPolicyAdminRepository {
  list(scope: TransactionScope, tenantId: string): Promise<BookingPolicy[]>;
  replace(
    scope: TransactionScope,
    tenantId: string,
    replacement: BookingPolicyReplacement,
  ): Promise<BookingPolicy>;
  removeOverride(
    scope: TransactionScope,
    tenantId: string,
    target: BookingPolicyOverrideTarget,
  ): Promise<void>;
}
