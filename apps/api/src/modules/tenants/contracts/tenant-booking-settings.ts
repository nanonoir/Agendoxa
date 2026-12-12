import type { TransactionScope } from '../../../platform/transactions/transaction-runner.js';
import type { tenants } from '@agendoxa/database';

export const TENANT_BOOKING_SETTINGS = Symbol('TENANT_BOOKING_SETTINGS');

export interface TenantBookingSettings {
  read(
    scope: TransactionScope,
    tenantId: string,
  ): Promise<Pick<typeof tenants.$inferSelect, 'currency' | 'collectionMode'>>;
}
