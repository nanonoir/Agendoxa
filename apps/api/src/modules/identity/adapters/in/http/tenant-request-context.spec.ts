import { NotFoundException } from '@nestjs/common';
import type { Request } from 'express';
import { describe, expect, it, vi } from 'vitest';
import { memberContext } from '../../../../../../test/doubles/tenant-context.double.js';
import { SessionProblemException } from '../../../../../platform/http/session-problem.js';
import type { SessionLifecycle } from '../../../application/session-lifecycle.js';
import { SessionHttp } from './session-http.js';
import { TenantRequestContext } from './tenant-request-context.js';

const origin = 'https://crm.example.test';
const token = Buffer.alloc(32, 7).toString('base64url');
const csrf = 'csrf-of-the-session';
const clock = { now: () => new Date(Date.UTC(2030, 0, 1)) };
const http = new SessionHttp(
  { publicOrigin: origin, cookieProfile: 'https' },
  clock,
);
const cookie = `${http.cookie(token, 60).split(';')[0]}`;
const active = {
  kind: 'active',
  userId: 'user-1',
  csrfToken: csrf,
  expiresAt: new Date(Date.UTC(2031, 0, 1)),
} as const;
const request = (method: string, headers: Record<string, string> = {}) =>
  ({ method, headers }) as unknown as Request;

function setup(resolved: unknown = active) {
  const sessions = { resolve: vi.fn().mockResolvedValue(resolved) };
  const memberships = {
    findActive: vi.fn().mockResolvedValue(memberContext()),
  };
  const subject = new TenantRequestContext(
    sessions as unknown as SessionLifecycle,
    http,
    memberships,
  );
  return { subject, sessions, memberships };
}
const problem = (error: unknown) =>
  error instanceof SessionProblemException ? error.problem : error;

describe('TenantRequestContext', () => {
  it('uses the path tenant only as a selector for the confirmed user', async () => {
    const { subject, memberships } = setup();
    const context = await subject.resolve(
      request('GET', { cookie }),
      'tenant-a',
    );
    expect(memberships.findActive).toHaveBeenCalledExactlyOnceWith(
      'tenant-a',
      'user-1',
    );
    expect(context).toEqual(memberContext());
  });

  it('answers 401 without a usable session and 503 when it cannot be confirmed', async () => {
    const none = setup();
    await expect(
      none.subject.resolve(request('GET'), 'tenant-a'),
    ).rejects.toMatchObject({
      problem: { status: 401, reason: 'session_required' },
    });
    const invalid = setup({ kind: 'invalid' });
    await expect(
      invalid.subject.resolve(request('GET', { cookie }), 'tenant-a'),
    ).rejects.toMatchObject({ problem: { status: 401 } });
    const down = setup({ kind: 'unavailable' });
    await expect(
      down.subject
        .resolve(request('GET', { cookie }), 'tenant-a')
        .catch(problem),
    ).resolves.toEqual({ status: 503 });
    expect(down.memberships.findActive).not.toHaveBeenCalled();
  });

  it('answers 404 when the user has no active membership', async () => {
    const { subject, memberships } = setup();
    memberships.findActive.mockResolvedValueOnce(null);
    await expect(
      subject.resolve(request('GET', { cookie }), 'tenant-a'),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('checks Origin before the store and CSRF after it, only for mutations', async () => {
    const { subject, sessions, memberships } = setup();
    await expect(
      subject.resolve(request('PATCH', { cookie }), 'tenant-a'),
    ).rejects.toMatchObject({
      problem: { status: 403, reason: 'origin_not_allowed' },
    });
    expect(sessions.resolve).not.toHaveBeenCalled();
    await expect(
      subject.resolve(
        request('PATCH', { cookie, origin, 'x-csrf-token': 'other' }),
        'tenant-a',
      ),
    ).rejects.toMatchObject({
      problem: { status: 403, reason: 'csrf_token_invalid' },
    });
    expect(memberships.findActive).not.toHaveBeenCalled();
    await expect(
      subject.resolve(
        request('DELETE', { cookie, origin, 'x-csrf-token': csrf }),
        'tenant-a',
      ),
    ).resolves.toEqual(memberContext());
  });
});
