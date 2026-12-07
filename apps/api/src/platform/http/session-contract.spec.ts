import { Buffer } from 'node:buffer';
import { readFileSync } from 'node:fs';
import {
  SESSION_ABSOLUTE_LIFETIME_SECONDS,
  SESSION_COOKIE_PROFILES,
  SESSION_FORBIDDEN_REASONS,
  SESSION_UNAUTHORIZED_REASONS,
  SIGN_IN_PASSWORD_MAX_UTF8_BYTES,
  selectSessionCookie,
  problemSchema,
  sessionClearCookieSchema,
  sessionSetCookieSchema,
  revokeOtherSessionsRequestSchema,
  sessionViewSchema,
  signInPasswordSchema,
  signInRequestSchema,
  tenantContextViewSchema,
} from '@agendoxa/shared';

const readFixture = (name: string): unknown =>
  JSON.parse(
    readFileSync(
      new URL(
        `../../../../../packages/shared/fixtures/${name}`,
        import.meta.url,
      ),
      'utf8',
    ),
  );

const bytes = (value: string): number => Buffer.byteLength(value, 'utf8');

describe('CRM session contracts (IAM-03 / CON-02)', () => {
  it('accepts 72 UTF-8 bytes, including multibyte and untrimmed input', () => {
    const ascii = 'a'.repeat(SIGN_IN_PASSWORD_MAX_UTF8_BYTES);
    const accents = 'é'.repeat(36);
    const composed = 'e\u0301'.repeat(24);
    const spaced = ` ${'a'.repeat(70)} `;

    for (const password of [ascii, accents, composed, spaced]) {
      expect(bytes(password)).toBe(SIGN_IN_PASSWORD_MAX_UTF8_BYTES);
      expect(signInPasswordSchema.parse(password)).toBe(password);
    }
    expect(composed.normalize('NFC')).not.toBe(composed);
  });

  it('rejects 73 UTF-8 bytes for ASCII and for a shorter multibyte string', () => {
    const ascii = 'a'.repeat(SIGN_IN_PASSWORD_MAX_UTF8_BYTES + 1);
    const multibyte = `${'é'.repeat(35)}€`;

    expect(bytes(ascii)).toBe(73);
    expect(ascii.length).toBe(73);
    expect(bytes(multibyte)).toBe(73);
    expect(multibyte.length).toBeLessThan(SIGN_IN_PASSWORD_MAX_UTF8_BYTES);
    expect(signInPasswordSchema.safeParse(ascii).success).toBe(false);
    expect(signInPasswordSchema.safeParse(multibyte).success).toBe(false);
    expect(signInPasswordSchema.safeParse('').success).toBe(false);
  });

  it('accepts the sign-in fixture and rejects an unknown field', () => {
    const fixture = readFixture('sign-in-request.success.json');
    const request = signInRequestSchema.parse(fixture);
    expect(request).toEqual(fixture);
    expect(
      signInRequestSchema.safeParse({ ...request, extra: true }).success,
    ).toBe(false);
  });

  it('keeps one session shape for zero, one and many memberships', () => {
    const views = readFixture('session-views.json') as {
      zero: unknown;
      one: unknown;
      many: unknown;
    };
    const zero = sessionViewSchema.parse(views.zero);
    const one = sessionViewSchema.parse(views.one);
    const many = sessionViewSchema.parse(views.many);
    for (const view of [one, many]) {
      expect(Object.keys(view)).toEqual(Object.keys(zero));
      expect(Object.keys(view.user)).toEqual(Object.keys(zero.user));
    }
    expect(zero.memberships).toHaveLength(0);
    expect(one.memberships).toHaveLength(1);
    expect(many.memberships.length).toBeGreaterThan(1);
    expect(
      sessionViewSchema.safeParse({ ...many, tenantId: many.user.id }).success,
    ).toBe(false);
  });

  it('requires a nonempty CSRF token in the session response', () => {
    const { zero } = readFixture('session-views.json') as { zero: unknown };
    const view = sessionViewSchema.parse(zero);
    expect(
      sessionViewSchema.safeParse({ ...view, csrfToken: '' }).success,
    ).toBe(false);
  });

  it('accepts each cookie profile and rejects a crossed set or clear', () => {
    const fixtures = readFixture('session-cookies.json') as Record<
      keyof typeof SESSION_COOKIE_PROFILES,
      { set: unknown; clear: unknown }
    >;
    const profiles = Object.keys(SESSION_COOKIE_PROFILES) as Array<
      keyof typeof SESSION_COOKIE_PROFILES
    >;
    expect(
      new Set(profiles.map((profile) => SESSION_COOKIE_PROFILES[profile].name))
        .size,
    ).toBe(profiles.length);

    for (const profile of profiles) {
      const set = selectSessionCookie(
        profile,
        SESSION_ABSOLUTE_LIFETIME_SECONDS,
      );
      const cleared = selectSessionCookie(profile, 0);
      expect(set.name).toBe(cleared.name);
      expect(set.secure).toBe(cleared.secure);
      expect(set.path).toBe(cleared.path);
      expect(sessionSetCookieSchema.parse(fixtures[profile].set)).toEqual(set);
      expect(sessionClearCookieSchema.parse(fixtures[profile].clear)).toEqual(
        cleared,
      );
    }

    const https = selectSessionCookie(
      'https',
      SESSION_ABSOLUTE_LIFETIME_SECONDS,
    );
    const http = selectSessionCookie('http', 1);
    const crossed = [
      { ...https, secure: http.secure },
      { ...http, secure: https.secure },
      { ...https, path: '/api' },
      { ...https, domain: 'example.test' },
      { ...https, name: 'not-a-session-cookie' },
    ];
    for (const cookie of crossed) {
      expect(sessionSetCookieSchema.safeParse(cookie).success).toBe(false);
      expect(
        sessionClearCookieSchema.safeParse({ ...cookie, maxAgeSeconds: 0 })
          .success,
      ).toBe(false);
    }
  });

  it('keeps only the two public 401 reasons', () => {
    expect(SESSION_UNAUTHORIZED_REASONS).toEqual({
      invalidCredentials: 'invalid_credentials',
      sessionRequired: 'session_required',
    });
  });

  it('validates problem fixtures against the wire contract', () => {
    const problems = readFixture('session-problems.json') as Record<
      string,
      unknown
    >;
    const expectations = {
      invalidCredentials: [401, 'unauthorized', 'invalid_credentials'],
      sessionRequired: [401, 'unauthorized', 'session_required'],
      originNotAllowed: [
        403,
        'forbidden',
        SESSION_FORBIDDEN_REASONS.originNotAllowed,
      ],
      csrfTokenInvalid: [
        403,
        'forbidden',
        SESSION_FORBIDDEN_REASONS.csrfTokenInvalid,
      ],
      reauthenticationFailed: [
        403,
        'forbidden',
        SESSION_FORBIDDEN_REASONS.reauthenticationFailed,
      ],
      passwordTooLong: [400, 'validation', undefined],
      unavailable: [503, 'external_dependency', undefined],
    };
    expect(Object.keys(problems).sort()).toEqual(
      Object.keys(expectations).sort(),
    );
    for (const [name, expected] of Object.entries(expectations)) {
      const { status, code, reason } = problemSchema.parse(problems[name]);
      expect([status, code, reason], name).toEqual(expected);
    }
    expect(problemSchema.parse(problems.passwordTooLong)).toMatchObject({
      errors: [{ path: '/password' }],
    });
  });

  it('sends Retry-After for login throttling and does not invent a reason', () => {
    const { body, headers } = readFixture('session-login-rate-limit.json') as {
      body: unknown;
      headers: Record<string, unknown>;
    };
    const problem = problemSchema.parse(body);
    expect(problem).toMatchObject({ status: 429, code: 'rate_limited' });
    expect(body).toEqual(problem);
    expect(problem).not.toHaveProperty('reason');
    expect(headers['Retry-After']).toMatch(/^[1-9]\d*$/);
    expect(headers['Cache-Control']).toBe('no-store');
  });

  it('accepts only the current password for revoke-others and does not transform it', () => {
    const fixture = readFixture(
      'revoke-other-sessions-request.success.json',
    ) as { password: string };
    const request = revokeOtherSessionsRequestSchema.parse(fixture);

    expect(request).toEqual(fixture);
    expect(request.password).toBe(fixture.password);
    expect(signInPasswordSchema.parse(request.password)).toBe(request.password);
    expect(request.password).toMatch(/^ /);
    expect(request.password).toMatch(/ $/);
    for (const body of [
      { ...request, email: 'ana@example.com' },
      { ...request, tenantId: '2d4c6e8a-1b3d-4f5a-9c7e-0a2b4c6d8e01' },
      { password: '' },
      { password: 'a'.repeat(SIGN_IN_PASSWORD_MAX_UTF8_BYTES + 1) },
      {},
    ]) {
      expect(revokeOtherSessionsRequestSchema.safeParse(body).success).toBe(
        false,
      );
    }
  });

  it('ends other sessions with 204, no body and no Set-Cookie', () => {
    const success = readFixture('session-revoke-others-success.json') as {
      status: number;
      headers: Record<string, unknown>;
    };

    expect(success).toEqual({
      status: 204,
      headers: { 'Cache-Control': 'no-store' },
    });
    expect(success).not.toHaveProperty('body');
    expect(success.headers).not.toHaveProperty('Set-Cookie');
  });

  it('limits revoke-others with Retry-After and does not invent a reason', () => {
    const { body, headers } = readFixture(
      'session-revoke-others-rate-limit.json',
    ) as {
      body: unknown;
      headers: Record<string, unknown>;
    };
    const problem = problemSchema.parse(body);

    expect(problem).toMatchObject({ status: 429, code: 'rate_limited' });
    expect(body).toEqual(problem);
    expect(problem).not.toHaveProperty('reason');
    expect(headers['Retry-After']).toMatch(/^[1-9]\d*$/);
    expect(headers['Cache-Control']).toBe('no-store');
    expect(headers).not.toHaveProperty('Set-Cookie');
  });

  it('publishes revoke-others without a tenant, idempotency key or Set-Cookie', () => {
    const openapi = readFileSync(
      new URL(
        '../../../../../docs/design-docs/api-contracts.openapi.yaml',
        import.meta.url,
      ),
      'utf8',
    );
    const start = openapi.indexOf('  /session/revoke-others:');
    const end = openapi.indexOf('  /tenants/{tenantId}/me:', start);
    const operation = openapi.slice(start, end);

    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);
    expect(operation).toContain('operationId: revokeOtherSessions');
    expect(operation).toContain('RevokeOtherSessionsRequest');
    expect(operation).toContain("'204':");
    expect(operation).toContain('reauthentication_failed');
    expect(operation).toContain('SessionRequired');
    expect(operation).toContain('SessionUnavailable');
    expect(operation).toContain('origin_not_allowed');
    expect(operation).toContain('csrf_token_invalid');
    expect(operation).toContain('Retry-After:');
    expect(operation.match(/PrivateCacheControl/g)).toHaveLength(4);
    expect(operation).toContain('Idempotency-Key');
    expect(operation).not.toContain('IdempotencyKey');
    expect(operation).not.toContain('parameters:');
    expect(operation).not.toContain('Set-Cookie:');
    expect(operation).not.toContain('tenantId');
    expect(openapi).toContain('RevokeOtherSessionsRequest:');
    expect(openapi).toContain('required: [password]');
  });

  it('accepts a tenant context view without treating it as the session', () => {
    const context = {
      tenantId: '2d4c6e8a-1b3d-4f5a-9c7e-0a2b4c6d8e01',
      membershipId: '0b6f1e3c-2a9d-4c51-8e3f-7a1b2c3d4e5f',
      role: {
        id: '1c2d3e4f-5a6b-4c7d-8e9f-0a1b2c3d4e5f',
        name: 'Admin',
        systemKey: 'ADMIN',
      },
      permissions: ['schedule.view'],
    };

    expect(tenantContextViewSchema.parse(context)).toEqual(context);
    expect(
      tenantContextViewSchema.safeParse({ ...context, csrfToken: 'token' })
        .success,
    ).toBe(false);
  });
});
