import type {
  EffectiveResourceWindow,
  EffectiveResourceWindowsInput,
  EffectiveResourceWindowsReader,
  EffectiveResourceWindowsResult,
} from '../../src/modules/catalog/contracts/effective-resource-windows-reader.js';
import type { TransactionScope } from '../../src/platform/transactions/transaction-runner.js';
import type { RecordingTransactionRunner } from './transaction-runner.double.js';

interface ResourceScheduleFixture {
  readonly tenantId: string;
  readonly resourceId: string;
  /** Already resolved, sorted and merged UTC windows. */
  readonly windows: readonly EffectiveResourceWindow[];
}

export class EffectiveResourceWindowsReaderDouble implements EffectiveResourceWindowsReader {
  constructor(
    private readonly runner: RecordingTransactionRunner,
    private readonly fixtures: readonly ResourceScheduleFixture[],
  ) {}

  async read(
    scope: TransactionScope,
    input: EffectiveResourceWindowsInput,
  ): Promise<EffectiveResourceWindowsResult> {
    const tenantId = input.tenantId.toLowerCase();
    const resourceId = input.resourceId.toLowerCase();
    this.runner.use(scope, 'effective-resource-windows', tenantId);

    const fixture = this.fixtures.find(
      (item) =>
        item.tenantId.toLowerCase() === tenantId &&
        item.resourceId.toLowerCase() === resourceId,
    );
    if (!fixture) return { kind: 'not_found' };

    const windows = fixture.windows
      .filter(({ startAt, endAt }) => startAt < input.to && endAt > input.from)
      .map(({ startAt, endAt }) => ({
        startAt: new Date(Math.max(startAt.getTime(), input.from.getTime())),
        endAt: new Date(Math.min(endAt.getTime(), input.to.getTime())),
      }));
    return { kind: 'found', windows };
  }
}
