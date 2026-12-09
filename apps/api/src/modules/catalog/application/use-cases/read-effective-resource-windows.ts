import type { TransactionScope } from '../../../../platform/transactions/transaction-runner.js';
import type { TenantTimezoneReader } from '../../../tenants/contracts/tenant-timezone-reader.js';
import type {
  EffectiveResourceWindowsInput,
  EffectiveResourceWindowsReader,
  EffectiveResourceWindowsResult,
  LocalDateResourceWindowsInput,
  LocalDateResourceWindowsReader,
} from '../../contracts/effective-resource-windows-reader.js';
import { calculateEffectiveResourceWindows } from '../../domain/effective-resource-windows.js';
import { localDateRangeToUtc } from '../../domain/timezone.js';
import type { ResourceScheduleReader } from '../ports/resource-schedule-reader.js';

export class ReadEffectiveResourceWindows
  implements EffectiveResourceWindowsReader, LocalDateResourceWindowsReader
{
  constructor(
    private readonly schedules: ResourceScheduleReader,
    private readonly timezones: TenantTimezoneReader,
  ) {}

  async read(
    scope: TransactionScope,
    input: EffectiveResourceWindowsInput,
  ): Promise<EffectiveResourceWindowsResult> {
    if (!(input.from < input.to))
      throw new RangeError('Expected from before to');
    const timeZone = await this.timezones.read(scope, input.tenantId);
    return this.resolve(scope, input, timeZone);
  }

  async readLocalDates(
    scope: TransactionScope,
    { tenantId, resourceId, from, to }: LocalDateResourceWindowsInput,
  ): Promise<EffectiveResourceWindowsResult> {
    const timeZone = await this.timezones.read(scope, tenantId);
    const bounds = localDateRangeToUtc(timeZone, from, to);
    return this.resolve(scope, { tenantId, resourceId, ...bounds }, timeZone);
  }

  private async resolve(
    scope: TransactionScope,
    input: EffectiveResourceWindowsInput,
    timeZone: string,
  ): Promise<EffectiveResourceWindowsResult> {
    const schedule = await this.schedules.read(scope, input);
    if (!schedule) return { kind: 'not_found' };
    return {
      kind: 'found',
      windows: calculateEffectiveResourceWindows({
        ...schedule,
        from: input.from,
        to: input.to,
        timeZone,
      }),
    };
  }
}
