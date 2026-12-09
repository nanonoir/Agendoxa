import { EffectiveResourceWindowsReaderDouble } from './effective-resource-windows-reader.double.js';
import { RecordingTransactionRunner } from './transaction-runner.double.js';

const tenantId = '00000000-0000-4000-8000-000000000089';
const foreignTenantId = '00000000-0000-4000-8000-000000000097';
const resourceId = '00000000-0000-4000-8000-000000000001';
const closedResourceId = '00000000-0000-4000-8000-000000000002';
const at = (time: string) => new Date(`2026-12-14T${time}:00Z`);
const input = { tenantId, resourceId, from: at('15:00'), to: at('18:00') };

describe('EffectiveResourceWindowsReaderDouble', () => {
  it('returns clipped UTC windows on the calling transaction scope', async () => {
    const runner = new RecordingTransactionRunner();
    const reader = new EffectiveResourceWindowsReaderDouble(runner, [
      {
        tenantId,
        resourceId,
        windows: [
          { startAt: at('12:00'), endAt: at('15:00') },
          { startAt: at('16:00'), endAt: at('20:00') },
        ],
      },
    ]);

    await runner.runInTenant(tenantId, async (scope) => {
      expect(await reader.read(scope, input)).toEqual({
        kind: 'found',
        windows: [{ startAt: at('16:00'), endAt: at('18:00') }],
      });
      expect(runner.events).toContainEqual({
        type: 'use',
        label: 'effective-resource-windows',
        scope,
      });
    });
  });

  it('distinguishes a closed resource from a foreign or missing resource', async () => {
    const runner = new RecordingTransactionRunner();
    const reader = new EffectiveResourceWindowsReaderDouble(runner, [
      { tenantId, resourceId: closedResourceId, windows: [] },
      { tenantId: foreignTenantId, resourceId, windows: [] },
    ]);

    await runner.runInTenant(tenantId, async (scope) => {
      const closed = { ...input, resourceId: closedResourceId };
      expect(await reader.read(scope, closed)).toEqual({
        kind: 'found',
        windows: [],
      });
      expect(await reader.read(scope, input)).toEqual({ kind: 'not_found' });
      await expect(
        reader.read(scope, { ...input, tenantId: foreignTenantId }),
      ).rejects.toThrow('another tenant');
    });
  });
});
