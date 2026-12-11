import type { TransactionScope } from '../../../../platform/transactions/transaction-runner.js';
import type {
  BookedPairPolicyReader,
  EffectiveBookingPolicyReader,
  EffectiveBookingPolicyResult,
} from '../../contracts/effective-booking-policy-reader.js';
import type {
  ServiceResourceCompatibility,
  ServiceResourceSelection,
} from '../../contracts/service-resource-compatibility.js';
import { resolveBookingPolicy } from '../../domain/resolve-booking-policy.js';
import type { BookingPolicyRepository } from '../ports/booking-policy-repository.js';

export class ReadEffectiveBookingPolicy
  implements EffectiveBookingPolicyReader, BookedPairPolicyReader
{
  constructor(
    private readonly policies: BookingPolicyRepository,
    private readonly catalog: ServiceResourceCompatibility,
  ) {}

  async read(
    scope: TransactionScope,
    selection: ServiceResourceSelection,
  ): Promise<EffectiveBookingPolicyResult> {
    const compatibility = await this.catalog.check(scope, selection);
    if (compatibility !== 'compatible') {
      return { kind: 'selection_rejected', reason: compatibility };
    }

    return {
      kind: 'found',
      policy: await this.readBookedPair(scope, selection),
    };
  }

  async readBookedPair(
    scope: TransactionScope,
    selection: ServiceResourceSelection,
  ) {
    return {
      serviceId: selection.serviceId,
      resourceId: selection.resourceId,
      ...resolveBookingPolicy(await this.policies.read(scope, selection)),
    };
  }
}
