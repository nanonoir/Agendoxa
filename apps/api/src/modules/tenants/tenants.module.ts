import { Module, type FactoryProvider } from '@nestjs/common';
import { tenants, type DatabaseConnection } from '@agendoxa/database';
import { eq } from 'drizzle-orm';
import {
  DATABASE_CONNECTION,
  DatabaseModule,
} from '../../database/database.module.js';
import { DrizzleTenantAuditTrail } from '../../platform/audit/drizzle-audit-trail.js';
import {
  PERMISSION_CHECKER,
  type PermissionChecker,
} from '../../platform/context/tenant-context.js';
import {
  DrizzleTransactionRunner,
  tenantTransactionOf,
} from '../../platform/transactions/drizzle-transaction-runner.js';
import {
  TENANT_GUARD,
  type TenantGuard,
} from '../../platform/transactions/tenant-guard.js';
import {
  TRANSACTION_RUNNER,
  type TransactionRunner,
} from '../../platform/transactions/transaction-runner.js';
import { DrizzleTenantProfileRepository } from './adapters/out/persistence/drizzle-tenant-profile-repository.js';
import { TenantProfiles } from './application/tenant-profiles.js';
import { DrizzleTenantDirectory } from './adapters/out/persistence/drizzle-tenant-directory.js';
import { DrizzlePublicTenantLookup } from './adapters/out/persistence/drizzle-public-tenant-lookup.js';
import { DrizzleTenantResourceAssignment } from './adapters/out/persistence/drizzle-tenant-resource-assignment.js';
import { DrizzleTenantGuard } from './adapters/out/persistence/drizzle-tenant-guard.js';
import { DrizzleTenantTimezoneReader } from './adapters/out/persistence/drizzle-tenant-timezone-reader.js';
import { DrizzlePublicTenantProfileReader } from './adapters/out/persistence/drizzle-public-tenant-profile-reader.js';
import { PUBLIC_TENANT_LOOKUP } from './contracts/public-tenant-lookup.js';
import { PUBLIC_TENANT_PROFILE_READER } from './contracts/public-tenant-profile.js';
import {
  TENANT_BOOKING_SETTINGS,
  type TenantBookingSettings,
} from './contracts/tenant-booking-settings.js';
import { TENANT_DIRECTORY } from './contracts/tenant-directory.js';
import { TENANT_RESOURCE_ASSIGNMENT } from './contracts/tenant-resource-assignment.js';
import {
  TENANT_DISPLAY_TIMEZONE_READER,
  TENANT_TIMEZONE_READER,
} from './contracts/tenant-timezone-reader.js';

// Not registered here: the private profile needs a permission checker and a
// session-based request context that only a composition above `identity`
// provides (IAM-05). `tenants` imports neither.
export const tenantProfilesProvider: FactoryProvider<TenantProfiles> = {
  provide: TenantProfiles,
  useFactory: (
    connection: DatabaseConnection,
    permissions: PermissionChecker,
    transactions: TransactionRunner,
  ) =>
    new TenantProfiles(
      new DrizzleTenantProfileRepository(connection),
      permissions,
      transactions,
      new DrizzleTenantAuditTrail(),
    ),
  inject: [DATABASE_CONNECTION, PERMISSION_CHECKER, TRANSACTION_RUNNER],
};

// `tenants` composes the transaction runner because the tenant-first guard of
// MOD-DM-08 runs on its table. Modules that start transactions import
// `TenantsModule` and inject `TRANSACTION_RUNNER`. Factories only store
// references: no connection is opened while providers are built.
@Module({
  imports: [DatabaseModule],
  providers: [
    {
      provide: PUBLIC_TENANT_LOOKUP,
      useFactory: (connection: DatabaseConnection) =>
        new DrizzlePublicTenantLookup(connection.db),
      inject: [DATABASE_CONNECTION],
    },
    {
      provide: PUBLIC_TENANT_PROFILE_READER,
      useFactory: (connection: DatabaseConnection) =>
        new DrizzlePublicTenantProfileReader(connection.db),
      inject: [DATABASE_CONNECTION],
    },
    {
      provide: TENANT_DIRECTORY,
      useFactory: (connection: DatabaseConnection) =>
        new DrizzleTenantDirectory(connection.db),
      inject: [DATABASE_CONNECTION],
    },
    {
      provide: TENANT_BOOKING_SETTINGS,
      useValue: {
        async read(scope, tenantId) {
          const [settings] = await tenantTransactionOf(scope, tenantId)
            .select({
              currency: tenants.currency,
              collectionMode: tenants.collectionMode,
            })
            .from(tenants)
            .where(eq(tenants.id, tenantId));
          if (!settings) throw new Error('Booking tenant settings are missing');
          return settings;
        },
      } satisfies TenantBookingSettings,
    },
    { provide: TENANT_GUARD, useFactory: () => new DrizzleTenantGuard() },
    { provide: TENANT_TIMEZONE_READER, useClass: DrizzleTenantTimezoneReader },
    {
      provide: TENANT_DISPLAY_TIMEZONE_READER,
      useExisting: TENANT_TIMEZONE_READER,
    },
    {
      provide: TENANT_RESOURCE_ASSIGNMENT,
      useClass: DrizzleTenantResourceAssignment,
    },
    {
      provide: TRANSACTION_RUNNER,
      useFactory: (connection: DatabaseConnection, guard: TenantGuard) =>
        new DrizzleTransactionRunner(connection.pool, guard),
      inject: [DATABASE_CONNECTION, TENANT_GUARD],
    },
  ],
  exports: [
    PUBLIC_TENANT_LOOKUP,
    PUBLIC_TENANT_PROFILE_READER,
    TENANT_DIRECTORY,
    TENANT_BOOKING_SETTINGS,
    TENANT_GUARD,
    TENANT_DISPLAY_TIMEZONE_READER,
    TENANT_TIMEZONE_READER,
    TENANT_RESOURCE_ASSIGNMENT,
    TRANSACTION_RUNNER,
  ],
})
export class TenantsModule {}
