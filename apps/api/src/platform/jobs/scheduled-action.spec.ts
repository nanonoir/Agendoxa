import { describe, expect, it } from 'vitest';
import {
  buildScheduledActionDedupeKey,
  createScheduledAction,
  InvalidScheduledActionError,
  SCHEDULED_ACTION_VERSION,
  UnsupportedJobVersionError,
  validateScheduledAction,
} from './scheduled-action.js';

describe('ScheduledAction contract', () => {
  const baseInput = {
    tenantId: 'tenant-1',
    kind: 'booking.hold-expiry.v1' as const,
    targetId: 'booking-42',
    generation: 'gen-1',
    dueAt: '2026-12-07T20:10:15.000Z',
  };

  it('builds a valid v1 action with canonical full-identity dedupeKey', () => {
    const action = createScheduledAction(baseInput);

    expect(action).toEqual({
      version: SCHEDULED_ACTION_VERSION,
      ...baseInput,
      dedupeKey: 'tenant-1:booking.hold-expiry.v1:booking-42:gen-1',
    });
    expect(Object.isFrozen(action)).toBe(true);
  });

  it('produces collision-free dedupe keys when segments contain colons', () => {
    const first = buildScheduledActionDedupeKey({
      tenantId: 't:1',
      kind: 'conversation.group.v1',
      targetId: 'conv-1',
      generation: 'g:2',
    });
    const second = buildScheduledActionDedupeKey({
      tenantId: 't',
      kind: 'conversation.group.v1',
      targetId: '1:conv-1:g',
      generation: '2',
    });

    expect(first).not.toBe(second);
  });

  it('rejects unknown payload versions with UnsupportedJobVersionError', () => {
    const action = createScheduledAction(baseInput);

    expect(() => validateScheduledAction({ ...action, version: 99 })).toThrow(
      UnsupportedJobVersionError,
    );
  });

  it('rejects unexpected extra fields to prevent secrets or stale data in payloads', () => {
    const action = createScheduledAction(baseInput);

    expect(() =>
      validateScheduledAction({ ...action, rawPhone: '+5491112345678' }),
    ).toThrow(InvalidScheduledActionError);
  });

  it('rejects a dedupeKey that omits generation or diverges from full identity', () => {
    expect(() =>
      createScheduledAction({
        ...baseInput,
        dedupeKey: 'tenant-1:booking.hold-expiry.v1:booking-42',
      }),
    ).toThrow(InvalidScheduledActionError);
  });

  it('rejects non-UTC or impossible calendar timestamps in dueAt', () => {
    expect(() =>
      createScheduledAction({
        ...baseInput,
        dueAt: '2026-12-07T20:10:15-03:00',
      }),
    ).toThrow(InvalidScheduledActionError);

    expect(() =>
      createScheduledAction({
        ...baseInput,
        dueAt: '2026-02-30T00:00:00Z',
      }),
    ).toThrow(InvalidScheduledActionError);
  });
});
