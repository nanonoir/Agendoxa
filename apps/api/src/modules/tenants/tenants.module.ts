import { Module } from '@nestjs/common';
import type { DatabaseConnection } from '@agendoxa/database';
import {
  DATABASE_CONNECTION,
  DatabaseModule,
} from '../../database/database.module.js';
import { DrizzleTransactionRunner } from '../../platform/transactions/drizzle-transaction-runner.js';
import {
  TENANT_GUARD,
  type TenantGuard,
} from '../../platform/transactions/tenant-guard.js';
import { TRANSACTION_RUNNER } from '../../platform/transactions/transaction-runner.js';
import { DrizzleTenantDirectory } from './adapters/out/persistence/drizzle-tenant-directory.js';
import { DrizzlePublicTenantLookup } from './adapters/out/persistence/drizzle-public-tenant-lookup.js';
import { DrizzleTenantResourceAssignment } from './adapters/out/persistence/drizzle-tenant-resource-assignment.js';
import { DrizzleTenantGuard } from './adapters/out/persistence/drizzle-tenant-guard.js';
import { DrizzleTenantTimezoneReader } from './adapters/out/persistence/drizzle-tenant-timezone-reader.js';
import { PUBLIC_TENANT_LOOKUP } from './contracts/public-tenant-lookup.js';
import { TENANT_DIRECTORY } from './contracts/tenant-directory.js';
import { TENANT_RESOURCE_ASSIGNMENT } from './contracts/tenant-resource-assignment.js';
import { TENANT_TIMEZONE_READER } from './contracts/tenant-timezone-reader.js';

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
      provide: TENANT_DIRECTORY,
      useFactory: (connection: DatabaseConnection) =>
        new DrizzleTenantDirectory(connection.db),
      inject: [DATABASE_CONNECTION],
    },
    { provide: TENANT_GUARD, useFactory: () => new DrizzleTenantGuard() },
    { provide: TENANT_TIMEZONE_READER, useClass: DrizzleTenantTimezoneReader },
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
    TENANT_DIRECTORY,
    TENANT_GUARD,
    TENANT_TIMEZONE_READER,
    TENANT_RESOURCE_ASSIGNMENT,
    TRANSACTION_RUNNER,
  ],
})
export class TenantsModule {}
