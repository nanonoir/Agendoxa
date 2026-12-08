import { describe, expect, it } from 'vitest';
import {
  buildScheduledActionDedupeKey,
  createScheduledAction,
  InvalidScheduledActionError,
  SCHEDULED_ACTION_VERSION,
  UnsupportedJobVersionError,
  validateScheduledAction,
} from './scheduled-action.js';
import { validateCancelActionRef } from './scheduler-port.js';

describe('ScheduledAction contract', () => {
  const baseInput = {
    tenantId: 'a0000000-0000-4000-8000-000000000001',
    kind: 'booking.hold-expiry.v1' as const,
    targetId: 'b0000000-0000-4000-8000-000000000042',
    generation: 'gen-1',
    dueAt: '2026-12-07T20:10:15.000Z',
  };

  it('builds a valid v1 action with canonical full-identity dedupeKey', () => {
    const action = createScheduledAction(baseInput);

    expect(action).toEqual({
      version: SCHEDULED_ACTION_VERSION,
      ...baseInput,
      dedupeKey: `${baseInput.tenantId}:${baseInput.kind}:${baseInput.targetId}:gen-1`,
    });
    expect(Object.isFrozen(action)).toBe(true);
  });

  it('canonicalizes both UUIDs consistently in all entry points', () => {
    const canonical = createScheduledAction(baseInput);
    const upper = {
      ...baseInput,
      tenantId: baseInput.tenantId.toUpperCase(),
      targetId: baseInput.targetId.toUpperCase(),
    };
    expect(buildScheduledActionDedupeKey(upper)).toBe(canonical.dedupeKey);
    expect(createScheduledAction(upper)).toEqual(canonical);
    expect(validateScheduledAction({ ...canonical, ...upper })).toEqual(
      canonical,
    );
  });

  it('keeps tenant, kind, target and generation independent', () => {
    const identities = [
      baseInput,
      { ...baseInput, tenantId: baseInput.targetId },
      { ...baseInput, targetId: baseInput.tenantId },
      { ...baseInput, kind: 'conversation.group.v1' as const },
      { ...baseInput, generation: 'g:2' },
      { ...baseInput, generation: 'g%3A2' },
      { ...baseInput, generation: ' g:2 ' },
    ];
    expect(new Set(identities.map(buildScheduledActionDedupeKey)).size).toBe(
      identities.length,
    );
    expect(
      createScheduledAction({ ...baseInput, generation: 'g:2' }).generation,
    ).toBe('g:2');
  });

  it.each(['tenantId', 'targetId'] as const)('rejects invalid %s', (field) => {
    const canonical = createScheduledAction(baseInput);
    for (const value of [
      'tenant-1',
      `${baseInput[field]}\n`,
      'a0000000-0000-4000-7000-000000000001',
    ]) {
      const invalid = { ...baseInput, [field]: value };
      expect(() => buildScheduledActionDedupeKey(invalid)).toThrow(
        InvalidScheduledActionError,
      );
      expect(() => createScheduledAction(invalid)).toThrow(
        InvalidScheduledActionError,
      );
      expect(() =>
        validateScheduledAction({ ...canonical, ...invalid }),
      ).toThrow(InvalidScheduledActionError);
    }
  });

  it('validates cancellation references and canonicalizes tenant and job IDs', () => {
    const ref = {
      tenantId: baseInput.tenantId,
      kind: baseInput.kind,
      jobId: baseInput.targetId,
    };
    expect(
      validateCancelActionRef({
        ...ref,
        tenantId: ref.tenantId.toUpperCase(),
        jobId: ref.jobId.toUpperCase(),
      }),
    ).toEqual(ref);
    for (const invalid of [
      { tenantId: 'tenant-a' },
      { jobId: 'job-a' },
      { kind: 'invalid' },
    ]) {
      expect(() => validateCancelActionRef({ ...ref, ...invalid })).toThrow(
        InvalidScheduledActionError,
      );
    }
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
        dedupeKey: `${baseInput.tenantId}:${baseInput.kind}:${baseInput.targetId}`,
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
