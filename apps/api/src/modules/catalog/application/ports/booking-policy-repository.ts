import type { TransactionScope } from '../../../../platform/transactions/transaction-runner.js';
import type { ServiceResourceSelection } from '../../contracts/service-resource-compatibility.js';
import type { BookingPolicyLayers } from '../../domain/resolve-booking-policy.js';

export interface BookingPolicyRepository {
  read(
    scope: TransactionScope,
    selection: ServiceResourceSelection,
  ): Promise<BookingPolicyLayers>;
}
