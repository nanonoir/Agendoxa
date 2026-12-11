import { describe, expect, it } from 'vitest';
import { readIdentityRuntimeConfig } from './identity-runtime-config.js';

const local = {
  NODE_ENV: 'development',
  IDENTITY_HTTP_ENABLED: 'true',
  IDENTITY_COOKIE_PROFILE: 'http',
  IDENTITY_PUBLIC_ORIGIN: 'http://localhost:3000',
};
const secure = {
  NODE_ENV: 'production',
  IDENTITY_HTTP_ENABLED: 'true',
  IDENTITY_COOKIE_PROFILE: 'https',
  IDENTITY_PUBLIC_ORIGIN: 'https://crm.example.test',
};

describe('readIdentityRuntimeConfig', () => {
  it('stays disabled unless explicitly enabled, whatever else is set', () => {
    for (const value of [undefined, '', 'false']) {
      expect(
        readIdentityRuntimeConfig({ ...local, IDENTITY_HTTP_ENABLED: value }),
      ).toBeNull();
    }
    expect(readIdentityRuntimeConfig({})).toBeNull();
  });

  it('rejects an unrecognized switch instead of guessing', () => {
    for (const value of ['TRUE', '1', 'yes', ' true']) {
      expect(() =>
        readIdentityRuntimeConfig({ ...local, IDENTITY_HTTP_ENABLED: value }),
      ).toThrow('IDENTITY_HTTP_ENABLED');
    }
  });

  it('accepts the local http and the production https profiles', () => {
    expect(readIdentityRuntimeConfig(local)?.http).toEqual({
      publicOrigin: 'http://localhost:3000',
      cookieProfile: 'http',
    });
    expect(readIdentityRuntimeConfig({ ...local, NODE_ENV: 'test' })).not.toBe(
      null,
    );
    expect(readIdentityRuntimeConfig(secure)?.http).toEqual({
      publicOrigin: 'https://crm.example.test',
      cookieProfile: 'https',
    });
  });

  it('bounds the bcrypt, admission and incident work', () => {
    const config = readIdentityRuntimeConfig(secure);
    expect(config?.bcrypt.concurrency).toBeGreaterThan(0);
    expect(config?.admission.maxKeys).toBeGreaterThan(0);
    expect(config?.incidents?.maxPending).toBeGreaterThan(0);
  });

  it('requires an explicit profile and refuses http outside development and test', () => {
    for (const profile of [undefined, '', 'HTTP', 'toString', 'both']) {
      expect(() =>
        readIdentityRuntimeConfig({
          ...local,
          IDENTITY_COOKIE_PROFILE: profile,
        }),
      ).toThrow('IDENTITY_COOKIE_PROFILE');
    }
    for (const nodeEnv of ['production', 'staging', '', undefined]) {
      expect(() =>
        readIdentityRuntimeConfig({ ...local, NODE_ENV: nodeEnv }),
      ).toThrow('only allowed when NODE_ENV');
    }
  });

  it('requires one exact origin of the selected profile', () => {
    const invalid = [
      undefined,
      '',
      'localhost:3000',
      'http://localhost:3000/',
      'http://localhost:3000/app',
      'HTTP://LOCALHOST:3000',
      'http://user@localhost:3000',
      'https://localhost:3000',
      'http://localhost:3000, http://other',
      '*',
    ];
    for (const origin of invalid) {
      expect(() =>
        readIdentityRuntimeConfig({ ...local, IDENTITY_PUBLIC_ORIGIN: origin }),
      ).toThrow('IDENTITY_PUBLIC_ORIGIN');
    }
    expect(() =>
      readIdentityRuntimeConfig({
        ...secure,
        IDENTITY_PUBLIC_ORIGIN: 'http://crm.example.test',
      }),
    ).toThrow('IDENTITY_PUBLIC_ORIGIN');
  });

  it('never echoes configured values in its messages', () => {
    const marker = 'http://secret-marker.example.test/path';
    let message = '';
    try {
      readIdentityRuntimeConfig({ ...local, IDENTITY_PUBLIC_ORIGIN: marker });
    } catch (error) {
      message = (error as Error).message;
    }
    expect(message).toContain('IDENTITY_PUBLIC_ORIGIN');
    expect(message).not.toContain('secret-marker');
  });
});
