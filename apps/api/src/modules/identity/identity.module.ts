import { type DynamicModule, Logger, Module } from '@nestjs/common';
import type { DatabaseConnection } from '@agendoxa/database';
import {
  DATABASE_CONNECTION,
  DatabaseModule,
} from '../../database/database.module.js';
import {
  TENANT_GUARD,
  type TenantGuard,
} from '../../platform/transactions/tenant-guard.js';
import {
  TENANT_DIRECTORY,
  type TenantDirectory,
} from '../tenants/contracts/tenant-directory.js';
import { TenantsModule } from '../tenants/index.js';
import { BcryptPasswordHasher } from './adapters/out/bcrypt-password-hasher.js';
import { DrizzleSessionReader } from './adapters/out/persistence/drizzle-session-reader.js';
import { DrizzleSessionViewReader } from './adapters/out/persistence/drizzle-session-view-reader.js';
import { DrizzleSessionWriter } from './adapters/out/persistence/drizzle-session-writer.js';
import { DrizzleUserDirectory } from './adapters/out/persistence/drizzle-user-directory.js';
import { observed } from './adapters/out/persistence/session-store-error.js';
import { AdmissionLimiter } from './application/admission-limiter.js';
import { AuthenticationCore } from './application/authentication-core.js';
import {
  createPasswordVerifier,
  DEFAULT_BCRYPT_COST,
  PasswordVerifier,
} from './application/password-verifier.js';
import {
  type BcryptWorkloadLimits,
  type Clock,
  type EmailCanonicalizer,
  SESSION_VIEW_READER,
  type SessionLifecycleStore,
  type SessionViewReader,
  type UserDirectory,
} from './application/ports.js';
import { SessionLifecycle } from './application/session-lifecycle.js';

/** Everything the composer must choose. Nothing here has a business default. */
export interface IdentityConfig {
  /** The rule is pending with the account writers (#30). */
  canonicalEmail: EmailCanonicalizer;
  bcrypt: BcryptWorkloadLimits;
  /** Keep fixed once credentials are issued. */
  bcryptCost?: number;
  admission: { maxKeys: number; maxInflight: number; maxWaitMs: number };
  lockTimeoutMs?: number;
  clock?: Clock;
}

const logger = new Logger('Identity');

function report(operation: string, sqlState: string | null): void {
  if (sqlState === '55P03') {
    logger.warn(`Session store contention in ${operation} (SQLSTATE 55P03)`);
  } else {
    logger.error(
      `Session store failure in ${operation} (SQLSTATE ${sqlState ?? 'none'})`,
    );
  }
}

/** `NaN` and the like would silently disable a bound. */
function assertLimits({
  bcrypt,
  admission,
  lockTimeoutMs,
}: IdentityConfig): void {
  const timer = 2 ** 31 - 1;
  const limits: [string, number, number, number?][] = [
    ['bcrypt.concurrency', bcrypt.concurrency, 1],
    // Zero queues nothing: work beyond the concurrency is refused at once.
    ['bcrypt.queueSize', bcrypt.queueSize, 0],
    ['bcrypt.waitMs', bcrypt.waitMs, 1, timer],
    ['admission.maxKeys', admission.maxKeys, 1],
    ['admission.maxInflight', admission.maxInflight, 1],
    ['admission.maxWaitMs', admission.maxWaitMs, 1, timer],
  ];
  if (lockTimeoutMs !== undefined) {
    // PostgreSQL stores lock_timeout in signed 32-bit milliseconds.
    limits.push(['lockTimeoutMs', lockTimeoutMs, 1, 2 ** 31 - 1]);
  }
  for (const [name, value, min, max = Number.MAX_SAFE_INTEGER] of limits) {
    if (!Number.isSafeInteger(value) || value < min || value > max) {
      throw new RangeError(`identity ${name} is out of range`);
    }
  }
}

function lifecycle(
  config: IdentityConfig,
  connection: DatabaseConnection,
  guard: TenantGuard,
  passwords: PasswordVerifier,
  admission: AdmissionLimiter,
): SessionLifecycle {
  const clock = config.clock ?? { now: () => new Date() };
  const directory = new DrizzleUserDirectory(connection.db);
  const reader = new DrizzleSessionReader(connection.db);
  const writer = new DrizzleSessionWriter(
    connection.pool,
    guard,
    config.lockTimeoutMs,
  );
  const users: UserDirectory = {
    findByCanonicalEmail: observed(report, 'findByCanonicalEmail', (email) =>
      directory.findByCanonicalEmail(email),
    ),
    findById: observed(report, 'findById', (id) => directory.findById(id)),
  };
  const sessions: SessionLifecycleStore = {
    findByDigest: observed(report, 'findByDigest', (digest) =>
      reader.findByDigest(digest),
    ),
    issue: observed(report, 'issue', writer.issue.bind(writer)),
    revokePresented: observed(
      report,
      'revokePresented',
      writer.revokePresented.bind(writer),
    ),
    changePassword: observed(
      report,
      'changePassword',
      writer.changePassword.bind(writer),
    ),
    closeOthers: observed(
      report,
      'closeOthers',
      writer.closeOthers.bind(writer),
    ),
    resetCredential: observed(
      report,
      'resetCredential',
      writer.resetCredential.bind(writer),
    ),
    deactivate: observed(report, 'deactivate', writer.deactivate.bind(writer)),
  };
  const auth = new AuthenticationCore({
    users,
    passwords,
    admission,
    canonicalEmail: config.canonicalEmail,
    // Incident persistence is not built (AUD-01). With no capacity the core
    // reports every signal as not recorded and never calls a sink.
    maxIncidents: 0,
    incidents: { record: () => Promise.reject(new Error('not recorded')) },
    log: {
      securityIncidentFailed: () =>
        logger.warn('Login security incident was not recorded'),
    },
  });
  return new SessionLifecycle({ auth, users, passwords, sessions, clock });
}

/**
 * Composition root of `identity`. No controller yet, and `AppModule` does not
 * register it: that needs the canonicalization rule and deployment settings.
 */
@Module({ imports: [DatabaseModule, TenantsModule] })
export class IdentityModule {
  static register(config: IdentityConfig): DynamicModule {
    assertLimits(config);
    return {
      module: IdentityModule,
      providers: [
        {
          // One bounded bcrypt workload for real, decoy and new hashes.
          provide: PasswordVerifier,
          useFactory: () =>
            createPasswordVerifier(
              new BcryptPasswordHasher(),
              config.bcrypt,
              config.bcryptCost ?? DEFAULT_BCRYPT_COST,
            ),
        },
        {
          // Login and reauthentication keep separate counters inside it.
          provide: AdmissionLimiter,
          useFactory: () => {
            const { maxKeys, maxInflight, maxWaitMs } = config.admission;
            const clock = config.clock ?? { now: () => new Date() };
            return new AdmissionLimiter(clock, maxKeys, maxInflight, maxWaitMs);
          },
        },
        {
          provide: SessionLifecycle,
          useFactory: (
            connection: DatabaseConnection,
            guard: TenantGuard,
            passwords: PasswordVerifier,
            admission: AdmissionLimiter,
          ) => lifecycle(config, connection, guard, passwords, admission),
          inject: [
            DATABASE_CONNECTION,
            TENANT_GUARD,
            PasswordVerifier,
            AdmissionLimiter,
          ],
        },
        {
          provide: SESSION_VIEW_READER,
          useFactory: (
            connection: DatabaseConnection,
            tenants: TenantDirectory,
          ): SessionViewReader => {
            const view = new DrizzleSessionViewReader(connection.db, tenants);
            return {
              findActive: observed(report, 'findActive', (userId) =>
                view.findActive(userId),
              ),
            };
          },
          inject: [DATABASE_CONNECTION, TENANT_DIRECTORY],
        },
      ],
    };
  }
}
