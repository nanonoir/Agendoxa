import type { Request } from 'express';
import { RequestValidationException } from '../request-validation.js';
import { canonicalJson, describeRequest } from './http-idempotency.js';

const key = 'a'.repeat(16);

function requestWith(
  rawHeaders: string[],
  route = '/api/v1/tenants/:tenantId/services',
  query: object = {},
) {
  const headers = new Map<string, string>();
  for (let i = 0; i < rawHeaders.length; i += 2) {
    const name = rawHeaders[i].toLowerCase();
    headers.set(
      name,
      [headers.get(name), rawHeaders[i + 1]].filter(Boolean).join(', '),
    );
  }
  return {
    method: 'post',
    path: '/ignored',
    route: { path: route },
    query,
    rawHeaders,
    header: (name: string) => headers.get(name.toLowerCase()),
  } as unknown as Request;
}

describe('describeRequest', () => {
  it('accepts one valid key and binds it to method, route and query', () => {
    const { key: read, target } = describeRequest(
      requestWith(['Idempotency-Key', key], undefined, { b: '1', a: '2' }),
    );
    expect(read).toBe(key);
    expect(target).toBe(
      '["POST","/api/v1/tenants/:tenantId/services",{"a":"2","b":"1"}]',
    );
  });

  it('rejects a repeated header even when every copy is valid', () => {
    expect(() =>
      describeRequest(
        requestWith([
          'Idempotency-Key',
          key,
          'idempotency-key',
          'b'.repeat(16),
        ]),
      ),
    ).toThrow(RequestValidationException);
  });

  it.each([
    [[]],
    [['Idempotency-Key', 'short']],
    [['Idempotency-Key', `${key}!`]],
  ])('rejects a missing or malformed key %j', (headers) => {
    expect(() => describeRequest(requestWith(headers))).toThrow(
      RequestValidationException,
    );
  });
});

describe('canonicalJson', () => {
  it('is independent of key order and distinguishes values', () => {
    expect(canonicalJson({ b: [1, { d: 1, c: null }], a: 'x' })).toBe(
      canonicalJson({ a: 'x', b: [1, { c: null, d: 1 }] }),
    );
    expect(canonicalJson({ a: 1 })).not.toBe(canonicalJson({ a: '1' }));
    expect(canonicalJson(undefined)).toBe('null');
  });
});
