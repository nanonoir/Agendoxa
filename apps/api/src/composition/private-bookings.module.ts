import { type DynamicModule, Module } from '@nestjs/common';
import type { DatabaseConnection } from '@agendoxa/database';
import {
  DATABASE_CONNECTION,
  DatabaseModule,
} from '../database/database.module.js';
import {
  BOOKING_HISTORY_REQUEST_CONTEXT,
  BookingHistoryController,
} from '../modules/bookings/adapters/in/http/booking-history.controller.js';
import {
  FREE_SLOTS_REQUEST_CONTEXT,
  FreeSlotsController,
} from '../modules/bookings/adapters/in/http/free-slots.controller.js';
import { DrizzleBookingCancellationRepository } from '../modules/bookings/adapters/out/persistence/drizzle-booking-cancellation-repository.js';
import { BookingsModule } from '../modules/bookings/index.js';
import { CatalogModule } from '../modules/catalog/index.js';
import {
  ADMIN_AUTHORITY,
  type AdminAuthority,
  IdentityModule,
  TENANT_REQUEST_CONTEXT,
} from '../modules/identity/index.js';
import { TenantsModule } from '../modules/tenants/index.js';
import {
  AdminOnlyError,
  PERMISSION_CHECKER,
  type PermissionChecker,
} from '../platform/context/tenant-context.js';
import { httpIdempotencyProvider } from '../platform/http/idempotency/index.js';
import {
  TRANSACTION_RUNNER,
  type TransactionRunner,
} from '../platform/transactions/transaction-runner.js';
import {
  BookingCancellationController,
  CANCELLATION_BOOKING_DETAIL,
  CANCELLATION_REQUEST_CONTEXT,
} from '../workflows/adapters/in/http/booking-cancellation.controller.js';
import { CancelBooking } from '../workflows/application/use-cases/cancel-booking.js';
import { CrmBookingReadsController } from './crm-booking-reads.controller.js';
import { CrmBookingViews } from './crm-booking-views.js';

@Module({
  imports: [BookingsModule, CatalogModule, DatabaseModule, TenantsModule],
  controllers: [
    FreeSlotsController,
    CrmBookingReadsController,
    BookingHistoryController,
    BookingCancellationController,
  ],
  providers: [
    CrmBookingViews,
    httpIdempotencyProvider,
    {
      provide: FREE_SLOTS_REQUEST_CONTEXT,
      useExisting: TENANT_REQUEST_CONTEXT,
    },
    {
      provide: BOOKING_HISTORY_REQUEST_CONTEXT,
      useExisting: TENANT_REQUEST_CONTEXT,
    },
    {
      provide: CANCELLATION_REQUEST_CONTEXT,
      useExisting: TENANT_REQUEST_CONTEXT,
    },
    { provide: CANCELLATION_BOOKING_DETAIL, useExisting: CrmBookingViews },
    {
      provide: CancelBooking,
      useFactory: (
        permissions: PermissionChecker,
        transactions: TransactionRunner,
        database: DatabaseConnection,
        authority: AdminAuthority,
      ) =>
        new CancelBooking(
          permissions,
          transactions,
          new DrizzleBookingCancellationRepository(database),
          async (scope, context) => {
            try {
              await authority.requireAdminInScope(scope, context);
              return true;
            } catch (error) {
              if (error instanceof AdminOnlyError) return false;
              throw error;
            }
          },
        ),
      inject: [
        PERMISSION_CHECKER,
        TRANSACTION_RUNNER,
        DATABASE_CONNECTION,
        ADMIN_AUTHORITY,
      ],
    },
  ],
})
export class PrivateBookingsModule {
  /** `identity` is `IdentityModule.register(...)` with `http` configured. */
  static register(identity: DynamicModule): DynamicModule {
    if (identity.module !== IdentityModule) {
      throw new Error('PrivateBookingsModule needs IdentityModule.register()');
    }
    const exported = identity.exports ?? [];
    for (const token of [
      TENANT_REQUEST_CONTEXT,
      PERMISSION_CHECKER,
      ADMIN_AUTHORITY,
    ]) {
      if (!exported.includes(token)) {
        throw new Error(
          `The identity composition must export ${token.description} (configure its http settings)`,
        );
      }
    }
    return { module: PrivateBookingsModule, imports: [identity] };
  }
}
