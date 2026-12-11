import { type DynamicModule, Logger, Module } from '@nestjs/common';
import type { DatabaseConnection } from '@agendoxa/database';
import { canonicalizeEmail } from '@agendoxa/shared';
import {
  DATABASE_CONNECTION,
  DatabaseModule,
} from '../../database/database.module.js';
import { PERMISSION_CHECKER } from '../../platform/context/tenant-context.js';
import { httpIdempotencyProvider } from '../../platform/http/idempotency/index.js';
import {
  TENANT_GUARD,
  type TenantGuard,
} from '../../platform/transactions/tenant-guard.js';
import {
  TRANSACTION_RUNNER,
  type TransactionRunner,
} from '../../platform/transactions/transaction-runner.js';
import {
  TENANT_DIRECTORY,
  type TenantDirectory,
} from '../tenants/contracts/tenant-directory.js';
import { TenantsModule } from '../tenants/index.js';
import {
  SessionHttp,
  type SessionHttpConfig,
} from './adapters/in/http/session-http.js';
import { SessionController } from './adapters/in/http/session.controller.js';
import { StaffMembershipsController } from './adapters/in/http/staff-memberships.controller.js';
import { StaffRolesController } from './adapters/in/http/staff-roles.controller.js';
import { TenantContextController } from './adapters/in/http/tenant-context.controller.js';
import {
  TENANT_REQUEST_CONTEXT,
  TenantRequestContext,
} from './adapters/in/http/tenant-request-context.js';
import { BcryptPasswordHasher } from './adapters/out/bcrypt-password-hasher.js';
import { DrizzleMembershipStore } from './adapters/out/persistence/drizzle-membership-store.js';
import { DrizzleOnboardingStore } from './adapters/out/persistence/drizzle-onboarding-store.js';
import { DrizzleLoginIncidentStore } from './adapters/out/persistence/drizzle-login-incidents.js';
import { DrizzleSessionReader } from './adapters/out/persistence/drizzle-session-reader.js';
import { DrizzleSessionViewReader } from './adapters/out/persistence/drizzle-session-view-reader.js';
import { DrizzleSessionWriter } from './adapters/out/persistence/drizzle-session-writer.js';
import { DrizzleStaffMembershipReader } from './adapters/out/persistence/drizzle-staff-membership-reader.js';
import { DrizzleStaffRoleRepository } from './adapters/out/persistence/drizzle-staff-role-repository.js';
import { DrizzleTenantAuthority } from './adapters/out/persistence/drizzle-tenant-authority.js';
import { DrizzleUserDirectory } from './adapters/out/persistence/drizzle-user-directory.js';
import { observed } from './adapters/out/persistence/session-store-error.js';
import { AdmissionLimiter } from './application/admission-limiter.js';
import { AuthenticationCore } from './application/authentication-core.js';
import { MembershipCommands } from './application/membership-commands.js';
import { OperatorCommands } from './application/operator-commands.js';
import { OperatorOnboarding } from './application/operator-onboarding.js';
import {
  createPasswordVerifier,
  DEFAULT_BCRYPT_COST,
  PasswordVerifier,
} from './application/password-verifier.js';
import {
  type BcryptWorkloadLimits,
  type Clock,
  SESSION_VIEW_READER,
  TENANT_CONTEXT_READER,
  type SessionLifecycleStore,
  type SessionViewReader,
  type UserDirectory,
} from './application/ports.js';
import { SessionLifecycle } from './application/session-lifecycle.js';
import { StaffMemberships } from './application/staff-memberships.js';
import { ADMIN_AUTHORITY, StaffRoles } from './application/staff-roles.js';

/** Everything the composer must choose. Nothing here has a business default. */
export interface IdentityConfig {
  bcrypt: BcryptWorkloadLimits;
  /** Keep fixed once credentials are issued. */
  bcryptCost?: number;
  admission: { maxKeys: number; maxInflight: number; maxWaitMs: number };
  lockTimeoutMs?: number;
  clock?: Clock;
  /**
   * Persists login security incidents (BR-IAM-12) off the response path.
   * `maxPending` bounds queued and running writes; `timeoutMs` bounds each
   * statement. Without it no incident is stored.
   */
  incidents?: { maxPending: number; timeoutMs?: number };
  /** Without it the module has no routes. */
  http?: SessionHttpConfig;
}

const logger = new Logger('Identity');
const systemClock: Clock = { now: () => new Date() };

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
  incidents,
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
  if (incidents) {
    limits.push(['incidents.maxPending', incidents.maxPending, 1]);
    if (incidents.timeoutMs !== undefined) {
      limits.push(['incidents.timeoutMs', incidents.timeoutMs, 1, timer]);
    }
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
  const clock = config.clock ?? systemClock;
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
    // The shared policy, also used by the account writers.
    canonicalEmail: canonicalizeEmail,
    // Without `incidents` there is no capacity: the core reports every signal
    // as not recorded and never calls the sink.
    maxIncidents: config.incidents?.maxPending ?? 0,
    incidents: config.incidents
      ? new DrizzleLoginIncidentStore(
          connection.pool,
          config.incidents.timeoutMs,
        )
      : { record: () => Promise.reject(new Error('not recorded')) },
    log: {
      securityIncidentFailed: () =>
        logger.warn('Login security incident was not recorded'),
    },
  });
  return new SessionLifecycle({ auth, users, passwords, sessions, clock });
}

/**
 * Composition root of `identity`. `AppModule` does not register it: that needs
 * the canonicalization rule and confirmed deployment settings.
 */
@Module({ imports: [DatabaseModule, TenantsModule] })
export class IdentityModule {
  static register(config: IdentityConfig): DynamicModule {
    assertLimits(config);
    // Built here so that a wrong origin or profile fails at composition.
    const http =
      config.http && new SessionHttp(config.http, config.clock ?? systemClock);
    return {
      module: IdentityModule,
      controllers: http
        ? [
            SessionController,
            TenantContextController,
            StaffRolesController,
            StaffMembershipsController,
          ]
        : [],
      // Consumers bind these in their composition; `identity` imports none.
      exports: [
        ADMIN_AUTHORITY,
        PERMISSION_CHECKER,
        OperatorOnboarding,
        OperatorCommands,
        MembershipCommands,
        ...(http ? [TENANT_REQUEST_CONTEXT] : []),
      ],
      providers: [
        {
          provide: DrizzleTenantAuthority,
          useFactory: (connection: DatabaseConnection) =>
            new DrizzleTenantAuthority(connection.db, report),
          inject: [DATABASE_CONNECTION],
        },
        { provide: PERMISSION_CHECKER, useExisting: DrizzleTenantAuthority },
        { provide: ADMIN_AUTHORITY, useExisting: DrizzleTenantAuthority },
        { provide: TENANT_CONTEXT_READER, useExisting: DrizzleTenantAuthority },
        ...(http
          ? [
              { provide: SessionHttp, useValue: http },
              {
                provide: TENANT_REQUEST_CONTEXT,
                useFactory: (
                  sessions: SessionLifecycle,
                  sessionHttp: SessionHttp,
                  authority: DrizzleTenantAuthority,
                ) => new TenantRequestContext(sessions, sessionHttp, authority),
                inject: [SessionLifecycle, SessionHttp, DrizzleTenantAuthority],
              },
              // Role administration reuses this module's authority, the
              // tenants module's guarded runner and the platform's replay.
              httpIdempotencyProvider,
              {
                provide: StaffRoles,
                useFactory: (
                  connection: DatabaseConnection,
                  authority: DrizzleTenantAuthority,
                  transactions: TransactionRunner,
                ) =>
                  new StaffRoles(
                    new DrizzleStaffRoleRepository(connection),
                    authority,
                    transactions,
                  ),
                inject: [
                  DATABASE_CONNECTION,
                  DrizzleTenantAuthority,
                  TRANSACTION_RUNNER,
                ],
              },
              {
                // Membership writes stay in MembershipCommands; this adds the
                // Admin check and the tenant-scoped read of the answer.
                provide: StaffMemberships,
                useFactory: (
                  connection: DatabaseConnection,
                  authority: DrizzleTenantAuthority,
                  commands: MembershipCommands,
                ) =>
                  new StaffMemberships(
                    new DrizzleStaffMembershipReader(connection),
                    authority,
                    commands,
                  ),
                inject: [
                  DATABASE_CONNECTION,
                  DrizzleTenantAuthority,
                  MembershipCommands,
                ],
              },
            ]
          : []),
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
            return new AdmissionLimiter(
              config.clock ?? systemClock,
              maxKeys,
              maxInflight,
              maxWaitMs,
            );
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
          // Operator ingress (PR6) only; no HTTP route consumes it.
          provide: OperatorOnboarding,
          useFactory: (
            connection: DatabaseConnection,
            guard: TenantGuard,
            passwords: PasswordVerifier,
          ) =>
            new OperatorOnboarding(
              new DrizzleOnboardingStore(
                connection.pool,
                guard,
                config.lockTimeoutMs,
              ),
              passwords,
            ),
          inject: [DATABASE_CONNECTION, TENANT_GUARD, PasswordVerifier],
        },
        {
          // Operator attach (PR6) and the Admin commands that
          // `StaffMemberships` exposes over HTTP; no route creates a membership.
          provide: MembershipCommands,
          useFactory: (connection: DatabaseConnection, guard: TenantGuard) =>
            new MembershipCommands(
              new DrizzleMembershipStore(
                connection.pool,
                guard,
                config.lockTimeoutMs,
              ),
            ),
          inject: [DATABASE_CONNECTION, TENANT_GUARD],
        },
        {
          // Operator ingress only (IAM-01 PR6); mandatory audit, no HTTP route.
          provide: OperatorCommands,
          useFactory: (
            connection: DatabaseConnection,
            guard: TenantGuard,
            passwords: PasswordVerifier,
          ) => {
            const writer = new DrizzleSessionWriter(
              connection.pool,
              guard,
              config.lockTimeoutMs,
            );
            return new OperatorCommands(
              {
                resetCredential: observed(
                  report,
                  'operatorReset',
                  writer.resetCredential.bind(writer),
                ),
                revokeSessions: observed(
                  report,
                  'operatorRevoke',
                  writer.revokeSessions.bind(writer),
                ),
                disable: observed(
                  report,
                  'operatorDisable',
                  writer.disable.bind(writer),
                ),
              },
              passwords,
              config.clock ?? systemClock,
            );
          },
          inject: [DATABASE_CONNECTION, TENANT_GUARD, PasswordVerifier],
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
