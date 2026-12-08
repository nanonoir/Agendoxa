import { describe, expect, it } from 'vitest';
import {
  buildExclusiveQueueOptions,
  DEFAULT_PGBOSS_SCHEMA,
  defaultRetryPolicyFor,
  readPgBossMigrationConfig,
  readPgBossRuntimeConfig,
  validatePgBossSchemaName,
} from './pg-boss-config.js';
import {
  EXTERNAL_SEND_NO_BLIND_RETRY_POLICY,
  SAFE_DB_RETRY_POLICY,
} from './index.js';

describe('pg-boss runtime configuration', () => {
  it('applies bounded MVP defaults without enabling workers', () => {
    const devConfig = readPgBossRuntimeConfig({ NODE_ENV: 'development' });
    expect(devConfig).toMatchObject({
      enabled: false,
      schema: DEFAULT_PGBOSS_SCHEMA,
      maxConnections: 4,
      pollingIntervalSeconds: 2,
      localConcurrency: 2,
      expireInSeconds: 60,
    });
  });

  it.each(['development', 'test', 'staging', 'production', undefined])(
    'requires explicit opt-in in %s',
    (NODE_ENV) => {
      expect(readPgBossRuntimeConfig({ NODE_ENV }).enabled).toBe(false);
      expect(
        readPgBossRuntimeConfig({ NODE_ENV, JOBS_ENABLED: 'false' }).enabled,
      ).toBe(false);
      expect(
        readPgBossRuntimeConfig({ NODE_ENV, JOBS_ENABLED: 'true' }).enabled,
      ).toBe(true);
    },
  );

  it('rejects ambiguous flags without reporting the value', () => {
    expect(() => readPgBossRuntimeConfig({ JOBS_ENABLED: '1' })).toThrow(
      /^JOBS_ENABLED must be true or false$/,
    );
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

describe('pg-boss migration credentials', () => {
  it.each(['development', 'test'])(
    'allows local fallback in %s',
    (NODE_ENV) => {
      expect(
        readPgBossMigrationConfig({ NODE_ENV, DATABASE_URL: 'local' }),
      ).toEqual({ connectionString: 'local', schema: DEFAULT_PGBOSS_SCHEMA });
    },
  );

  it.each(['staging', 'production', 'preview', undefined])(
    'requires explicit migration credentials in %s',
    (NODE_ENV) => {
      expect(() =>
        readPgBossMigrationConfig({
          NODE_ENV,
          DATABASE_URL: 'runtime-credential',
          PGBOSS_DATABASE_URL: ' ',
        }),
      ).toThrow(/^PGBOSS_DATABASE_URL is required for jobs schema migration$/);
      expect(
        readPgBossMigrationConfig({
          NODE_ENV,
          DATABASE_URL: 'runtime',
          PGBOSS_DATABASE_URL: 'migrator',
        }).connectionString,
      ).toBe('migrator');
    },
  );
});
