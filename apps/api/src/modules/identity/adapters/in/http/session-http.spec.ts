import {
  signInRequestSchema,
  type SessionCookieProfile,
} from '@agendoxa/shared';
import type { Request } from 'express';
import { describe, expect, it } from 'vitest';
import { RequestValidationException } from '../../../../../platform/http/request-validation.js';
import { SessionProblemException } from '../../../../../platform/http/session-problem.js';
import { parseSessionBody, SessionHttp } from './session-http.js';

const now = Date.UTC(2030, 0, 1);
const clock = { now: () => new Date(now) };
const publicOrigin = 'https://crm.example.test';
const secure = new SessionHttp({ publicOrigin, cookieProfile: 'https' }, clock);
const plain = new SessionHttp(
  { publicOrigin: 'http://localhost:3000', cookieProfile: 'http' },
  clock,
);
const request = (
  headers: Record<string, string> = {},
  body?: unknown,
  json = true,
) => ({ headers, body, is: () => json }) as unknown as Request;
const refusal = (run: () => unknown) => {
  try {
    run();
  } catch (error) {
    if (error instanceof SessionProblemException) return error.problem;
    if (error instanceof RequestValidationException) return error.issues;
    throw error;
  }
  return null;
};

describe('session HTTP rules', () => {
  it('refuses settings that are not one exact origin of the profile', () => {
    for (const [origin, profile] of [
      ['*', 'https'],
      ['null', 'https'],
      [`${publicOrigin}/`, 'https'],
      [`${publicOrigin}:443`, 'https'],
      ['http://crm.example.test', 'https'],
      [publicOrigin, 'http'],
      [publicOrigin, 'other'],
    ]) {
      const config = {
        publicOrigin: origin,
        cookieProfile: profile as SessionCookieProfile,
      };
      expect(() => new SessionHttp(config, clock)).toThrow(RangeError);
    }
  });

  it('writes one cookie profile and bounds its lifetime', () => {
    expect(secure.cookie('token', 60)).toBe(
      '__Host-agendoxa_session=token; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=60',
    );
    expect(plain.cookie('', 0)).toBe(
      'agendoxa_session=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0',
    );
    const at = (ms: number) => secure.maxAgeUntil(new Date(now + ms));
    expect([at(1_999), at(999), at(1e11)]).toEqual([1, 0, 2_592_000]);
    // Already expired, by less than a second or by days.
    expect([at(0), at(-1), at(-1e9)]).toEqual([0, 0, 0]);
  });

  it('reads only the selected name, and only once', () => {
    const read = (cookie: string) => plain.readToken(request({ cookie }));
    expect(read('other=1; agendoxa_session=abc')).toBe('abc');
    expect(read('__Host-agendoxa_session=abc')).toBeNull();
    expect(read('agendoxa_session=a; agendoxa_session=b')).toBeNull();
    expect(plain.readToken(request())).toBeNull();
  });

  it('matches Origin and CSRF exactly', () => {
    const origin = (headers: Record<string, string>) =>
      refusal(() => secure.assertOrigin(request(headers)));
    expect(origin({ origin: publicOrigin })).toBeNull();
    const refused: Record<string, string>[] = [
      {},
      { origin: 'null' },
      { host: publicOrigin },
      { origin: 'https://evil.example.test' },
      { origin: `${publicOrigin}.evil.test` },
      { origin: 'http://crm.example.test' },
    ];
    for (const headers of refused) {
      expect(origin(headers)).toEqual({
        status: 403,
        reason: 'origin_not_allowed',
      });
    }
    const csrf = (headers: Record<string, string>) =>
      refusal(() => secure.assertCsrf(request(headers), 'expected'));
    expect(csrf({ 'x-csrf-token': 'expected' })).toBeNull();
    expect(csrf({})).toEqual({ status: 403, reason: 'csrf_token_invalid' });
    for (const value of ['', 'expecte', 'expected ', 'expected, expected']) {
      expect(csrf({ 'x-csrf-token': value })).toEqual({
        status: 403,
        reason: 'csrf_token_invalid',
      });
    }
  });

  it('validates JSON bodies without naming what the client sent', () => {
    const body = { email: 'a@example.test', password: ' kept ' };
    const parse = (value: unknown, json?: boolean) =>
      refusal(() =>
        parseSessionBody(signInRequestSchema, request({}, value, json)),
      );
    expect(parseSessionBody(signInRequestSchema, request({}, body))).toEqual(
      body,
    );
    expect(parse(body, false)).toEqual([
      { path: '', message: 'Expected a JSON body' },
    ]);
    expect(parse({ ...body, 'secret-key': 1 })).toEqual([
      { path: '', message: 'Unknown fields are not allowed' },
    ]);
    expect(parse({ ...body, password: 'é'.repeat(37) })).toEqual([
      { path: '/password', message: 'Must be at most 72 UTF-8 bytes' },
    ]);
  });
});
