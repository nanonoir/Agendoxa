import { describe, expect, it } from 'vitest';
import {
  DEFAULT_PURGE_BATCH_SIZE,
  DEFAULT_PURGE_TIMEOUT_MS,
  readIdempotencyPurgeConfig,
} from './purge-expired-idempotency.js';

const url = 'postgres://purge@db.example.test/agendoxa';

describe('readIdempotencyPurgeConfig', () => {
  it('requires dedicated credentials outside development/test', () => {
    expect(() =>
      readIdempotencyPurgeConfig({
        NODE_ENV: 'production',
        DATABASE_URL: url,
      }),
    ).toThrow('IDEMPOTENCY_PURGE_DATABASE_URL is required');
    expect(() => readIdempotencyPurgeConfig({})).toThrow();
  });

  it('falls back to DATABASE_URL only in explicit development/test', () => {
    for (const NODE_ENV of ['development', 'test']) {
      expect(
        readIdempotencyPurgeConfig({ NODE_ENV, DATABASE_URL: url })
          .connectionString,
      ).toBe(url);
    }
  });

  it('uses bounded defaults and rejects unbounded or invalid values', () => {
    const base = { IDEMPOTENCY_PURGE_DATABASE_URL: url };
    expect(readIdempotencyPurgeConfig(base)).toEqual({
      connectionString: url,
      batchSize: DEFAULT_PURGE_BATCH_SIZE,
      timeoutMs: DEFAULT_PURGE_TIMEOUT_MS,
    });
    for (const IDEMPOTENCY_PURGE_BATCH_SIZE of [
      '0',
      '-1',
      '1.5',
      'x',
      '5001',
    ]) {
      expect(() =>
        readIdempotencyPurgeConfig({ ...base, IDEMPOTENCY_PURGE_BATCH_SIZE }),
      ).toThrow('IDEMPOTENCY_PURGE_BATCH_SIZE');
    }
    for (const IDEMPOTENCY_PURGE_TIMEOUT_MS of ['0', 'x', '60001']) {
      expect(() =>
        readIdempotencyPurgeConfig({ ...base, IDEMPOTENCY_PURGE_TIMEOUT_MS }),
      ).toThrow('IDEMPOTENCY_PURGE_TIMEOUT_MS');
    }
  });
});
