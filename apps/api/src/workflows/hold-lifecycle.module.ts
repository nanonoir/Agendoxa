import { Module } from '@nestjs/common';
import type { DatabaseConnection } from '@agendoxa/database';
import {
  DATABASE_CONNECTION,
  DatabaseModule,
} from '../database/database.module.js';
import { BookingsModule } from '../modules/bookings/index.js';
import { DrizzleBookingCancellationRepository } from '../modules/bookings/adapters/out/persistence/drizzle-booking-cancellation-repository.js';
import {
  BOOKING_OPERATION_STORE,
  type AdmittedBookingOperationStore,
} from '../modules/bookings/contracts/booking-operation-store.js';
import { CatalogModule } from '../modules/catalog/index.js';
import {
  BOOKED_PAIR_POLICY_READER,
  type BookedPairPolicyReader,
} from '../modules/catalog/contracts/effective-booking-policy-reader.js';
import { CustomersModule } from '../modules/customers/customers.module.js';
import {
  CUSTOMER_RESTRICTIONS,
  type CustomerRestrictions,
} from '../modules/customers/contracts/customer-restrictions.js';
import {
  ConversationAdmissionService,
  MessagingModule,
} from '../modules/messaging/index.js';
import { JobsModule, PG_BOSS_WORKER } from '../platform/jobs/jobs.module.js';
import type { PgBossWorkerService } from '../platform/jobs/pg-boss-worker.service.js';
import {
  TRANSACTION_RUNNER,
  type TransactionRunner,
} from '../platform/transactions/transaction-runner.js';
import { TenantsModule } from '../modules/tenants/index.js';
import { HoldLifecycle } from './application/use-cases/hold-lifecycle.js';

export function holdOperationRetentionDays(): number {
  const value = Number(process.env.BOOKING_OPERATION_RETENTION_DAYS ?? 30);
  if (!Number.isSafeInteger(value) || value < 1) {
    throw new Error(
      'BOOKING_OPERATION_RETENTION_DAYS must be a positive integer',
    );
  }
  return value;
}

@Module({
  imports: [
    DatabaseModule,
    TenantsModule,
    BookingsModule,
    CatalogModule,
    CustomersModule,
    MessagingModule,
    JobsModule,
  ],
  providers: [
    {
      provide: HoldLifecycle,
      inject: [
        TRANSACTION_RUNNER,
        ConversationAdmissionService,
        BOOKING_OPERATION_STORE,
        DATABASE_CONNECTION,
        CUSTOMER_RESTRICTIONS,
        BOOKED_PAIR_POLICY_READER,
        PG_BOSS_WORKER,
      ],
      useFactory: (
        transactions: TransactionRunner,
        admissions: ConversationAdmissionService,
        operations: AdmittedBookingOperationStore,
        database: DatabaseConnection,
        restrictions: CustomerRestrictions,
        policies: BookedPairPolicyReader,
        worker: PgBossWorkerService,
      ) => {
        const lifecycle = new HoldLifecycle(
          transactions,
          admissions,
          operations,
          new DrizzleBookingCancellationRepository(database),
          restrictions,
          policies,
          undefined,
          holdOperationRetentionDays(),
        );
        worker.registerHandler('booking.hold-expiry.v1', (action) =>
          lifecycle.expire(action),
        );
        return lifecycle;
      },
    },
  ],
  exports: [HoldLifecycle],
})
export class HoldLifecycleModule {}
