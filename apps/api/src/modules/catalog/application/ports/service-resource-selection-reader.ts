import type { TransactionScope } from '../../../../platform/transactions/transaction-runner.js';
import type { ServiceResourceSelection } from '../../contracts/service-resource-compatibility.js';

export interface ServiceResourceSelectionFacts {
  /** Null means that the record was not found in the selected tenant. */
  serviceActive: boolean | null;
  resourceActive: boolean | null;
  linked: boolean;
}

export interface ServiceResourceSelectionReader {
  /** Reads services, resources and their link by tenant and both identifiers. */
  read(
    scope: TransactionScope,
    selection: ServiceResourceSelection,
  ): Promise<ServiceResourceSelectionFacts>;
}

export interface ServiceResourceUnlinkRepository extends ServiceResourceSelectionReader {
  unlink(
    scope: TransactionScope,
    selection: ServiceResourceSelection,
  ): Promise<void>;
}
