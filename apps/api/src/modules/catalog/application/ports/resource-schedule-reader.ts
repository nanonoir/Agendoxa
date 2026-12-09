import type { TransactionScope } from '../../../../platform/transactions/transaction-runner.js';
import type { EffectiveResourceWindowsInput } from '../../contracts/effective-resource-windows-reader.js';
import type { EffectiveResourceWindowsSchedule } from '../../domain/effective-resource-windows.js';

export interface ResourceScheduleReader {
  read(
    scope: TransactionScope,
    input: EffectiveResourceWindowsInput,
  ): Promise<EffectiveResourceWindowsSchedule | null>;
}
