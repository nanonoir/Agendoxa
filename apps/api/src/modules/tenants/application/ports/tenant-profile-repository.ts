import type {
  TenantProfile,
  UpdateTenantProfileRequest,
} from '@agendoxa/shared';
import type { TransactionScope } from '../../../../platform/transactions/transaction-runner.js';

/** Both operations are scoped by the tenant of the verified context. */
export interface TenantProfileRepository {
  find(tenantId: string): Promise<TenantProfile | undefined>;
  /** Only name and branding change. Inside the guarded tenant transaction. */
  update(
    scope: TransactionScope,
    tenantId: string,
    patch: UpdateTenantProfileRequest,
  ): Promise<TenantProfile | undefined>;
}
