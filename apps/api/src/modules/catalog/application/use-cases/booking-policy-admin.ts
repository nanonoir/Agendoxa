import type { TransactionScope } from '../../../../platform/transactions/transaction-runner.js';
import type { EffectiveBookingPolicyReader } from '../../contracts/effective-booking-policy-reader.js';
import type { ServiceResourceSelection } from '../../contracts/service-resource-compatibility.js';
import type {
  BookingPolicyAdminRepository,
  BookingPolicyOverrideTarget,
  BookingPolicyReplacement,
} from '../ports/booking-policy-repository.js';
import { CatalogItemNotFoundError } from './catalog-admin.service.js';

export class BookingPolicyAdmin {
  constructor(
    private readonly repository: BookingPolicyAdminRepository,
    private readonly effective: EffectiveBookingPolicyReader,
  ) {}

  async list(scope: TransactionScope, tenantId: string) {
    return { items: await this.repository.list(scope, tenantId) };
  }

  async preview(scope: TransactionScope, selection: ServiceResourceSelection) {
    const result = await this.effective.read(scope, selection);
    if (result.kind !== 'found') throw new CatalogItemNotFoundError();
    return result.policy;
  }

  replace(
    scope: TransactionScope,
    tenantId: string,
    replacement: BookingPolicyReplacement,
  ) {
    return this.repository.replace(scope, tenantId, replacement);
  }

  removeOverride(
    scope: TransactionScope,
    tenantId: string,
    target: BookingPolicyOverrideTarget,
  ) {
    return this.repository.removeOverride(scope, tenantId, target);
  }
}
