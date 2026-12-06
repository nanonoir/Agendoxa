import { Module } from '@nestjs/common';
import type { DatabaseConnection } from '@agendoxa/database';
import {
  DATABASE_CONNECTION,
  DatabaseModule,
} from '../../database/database.module.js';
import { DrizzleTransactionRunner } from '../../platform/transactions/drizzle-transaction-runner.js';
import { TRANSACTION_RUNNER } from '../../platform/transactions/transaction-runner.js';
import { DrizzlePublicTenantLookup } from './adapters/out/persistence/drizzle-public-tenant-lookup.js';
import { DrizzleTenantGuard } from './adapters/out/persistence/drizzle-tenant-guard.js';
import { PUBLIC_TENANT_LOOKUP } from './contracts/public-tenant-lookup.js';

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
      provide: TRANSACTION_RUNNER,
      useFactory: (connection: DatabaseConnection) =>
        new DrizzleTransactionRunner(connection.pool, new DrizzleTenantGuard()),
      inject: [DATABASE_CONNECTION],
    },
  ],
  exports: [PUBLIC_TENANT_LOOKUP, TRANSACTION_RUNNER],
})
export class TenantsModule {}
