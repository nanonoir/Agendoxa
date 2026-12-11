import type { TransactionScope } from '../../../../platform/transactions/transaction-runner.js';
import type {
  ServiceResourceCompatibility,
  ServiceResourceCompatibilityResult,
  ServiceResourceSelection,
} from '../../contracts/service-resource-compatibility.js';
import type { ServiceResourceSelectionReader } from '../ports/service-resource-selection-reader.js';

export class CheckServiceResourceCompatibility implements ServiceResourceCompatibility {
  constructor(private readonly reader: ServiceResourceSelectionReader) {}

  async check(
    scope: TransactionScope,
    selection: ServiceResourceSelection,
  ): Promise<ServiceResourceCompatibilityResult> {
    const { serviceActive, resourceActive, linked } = await this.reader.read(
      scope,
      selection,
    );
    if (serviceActive === null || resourceActive === null) return 'not_found';
    if (!serviceActive) return 'inactive_service';
    if (!resourceActive) return 'inactive_resource';
    return linked ? 'compatible' : 'incompatible_resource';
  }
}
