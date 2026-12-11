import { describe, expect, it } from 'vitest';
import { toAgentBusinessContext } from './business-clock.js';

describe('tenant-local agent clock', () => {
  it('uses the day in the tenant timezone', () => {
    expect(
      toAgentBusinessContext(
        'Demo',
        'America/Argentina/Buenos_Aires',
        new Date('2026-12-11T01:20:00Z'),
      ),
    ).toEqual({
      name: 'Demo',
      timezone: 'America/Argentina/Buenos_Aires',
      localDate: '2026-12-10',
      localTime: '22:20',
    });
  });

  it('follows daylight-saving transitions', () => {
    const before = new Date('2026-03-08T06:59:00Z');
    const after = new Date('2026-03-08T07:00:00Z');
    expect(
      toAgentBusinessContext('Demo', 'America/New_York', before).localTime,
    ).toBe('01:59');
    expect(
      toAgentBusinessContext('Demo', 'America/New_York', after).localTime,
    ).toBe('03:00');
  });
});
