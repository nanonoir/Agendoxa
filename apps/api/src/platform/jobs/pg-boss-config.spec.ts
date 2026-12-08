import { describe, expect, it } from 'vitest';
import {
  buildExclusiveQueueOptions,
  DEFAULT_PGBOSS_SCHEMA,
  defaultRetryPolicyFor,
  readPgBossRuntimeConfig,
  validatePgBossSchemaName,
} from './pg-boss-config.js';
import {
  EXTERNAL_SEND_NO_BLIND_RETRY_POLICY,
  SAFE_DB_RETRY_POLICY,
} from './index.js';

describe('pg-boss runtime configuration', () => {
  it('applies bounded MVP defaults and disables workers by default in test env', () => {
    const devConfig = readPgBossRuntimeConfig({ NODE_ENV: 'development' });
    expect(devConfig).toMatchObject({
      enabled: true,
      schema: DEFAULT_PGBOSS_SCHEMA,
      maxConnections: 4,
      pollingIntervalSeconds: 2,
      localConcurrency: 2,
      expireInSeconds: 60,
    });

    const testConfig = readPgBossRuntimeConfig({ NODE_ENV: 'test' });
    expect(testConfig.enabled).toBe(false);
  });

  it('rejects public or invalid schema identifiers', () => {
    expect(() => validatePgBossSchemaName('public')).toThrow(/public/);
    expect(() => validatePgBossSchemaName('Bad-Schema!')).toThrow(/Invalid/);
    expect(validatePgBossSchemaName('pgboss_custom')).toBe('pgboss_custom');
  });

  it('configures exclusive queue policy and distinguishes DB vs external-send retry policies', () => {
    const config = readPgBossRuntimeConfig({ NODE_ENV: 'production' });

    expect(defaultRetryPolicyFor('booking.hold-expiry.v1')).toEqual(
      SAFE_DB_RETRY_POLICY,
    );
    expect(defaultRetryPolicyFor('notification.dispatch.v1')).toEqual(
      EXTERNAL_SEND_NO_BLIND_RETRY_POLICY,
    );

    const holdQueue = buildExclusiveQueueOptions(
      'booking.hold-expiry.v1',
      config,
    );
    expect(holdQueue).toMatchObject({
      policy: 'exclusive',
      retryLimit: 5,
      retryDelay: 1,
      retryBackoff: true,
      retryDelayMax: 30,
    });

    const sendQueue = buildExclusiveQueueOptions(
      'notification.dispatch.v1',
      config,
    );
    expect(sendQueue).toMatchObject({
      policy: 'exclusive',
      retryLimit: 0,
      retryBackoff: false,
    });
  });
});
