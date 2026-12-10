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
  BOOKING_OUTCOME_CONTEXT,
  BOOKING_OUTCOME_DETAIL,
  BookingOutcomeController,
} from '../modules/bookings/adapters/in/http/booking-outcome.controller.js';
import {
  FREE_SLOTS_REQUEST_CONTEXT,
  FreeSlotsController,
} from '../modules/bookings/adapters/in/http/free-slots.controller.js';
import { DrizzleBookingCancellationRepository } from '../modules/bookings/adapters/out/persistence/drizzle-booking-cancellation-repository.js';
import { DrizzleBookingOutcomeRepository } from '../modules/bookings/adapters/out/persistence/drizzle-booking-outcome-repository.js';
import { DrizzleBookingRescheduleRepository } from '../modules/bookings/adapters/out/persistence/drizzle-booking-reschedule-repository.js';
import { BookingOutcomes } from '../modules/bookings/application/use-cases/booking-outcomes.js';
import {
  BOOKING_CLAIM_PREPARER,
  type BookingClaimPreparer,
} from '../modules/bookings/contracts/booking-claim-preparer.js';
import { BookingsModule } from '../modules/bookings/index.js';
import {
  BOOKED_PAIR_POLICY_READER,
  type BookedPairPolicyReader,
} from '../modules/catalog/contracts/effective-booking-policy-reader.js';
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
  type TenantContext,
} from '../platform/context/tenant-context.js';
import { httpIdempotencyProvider } from '../platform/http/idempotency/index.js';
import {
  TRANSACTION_RUNNER,
  type TransactionRunner,
  type TransactionScope,
} from '../platform/transactions/transaction-runner.js';
import {
  BookingCancellationController,
  CANCELLATION_BOOKING_DETAIL,
  CANCELLATION_REQUEST_CONTEXT,
} from '../workflows/adapters/in/http/booking-cancellation.controller.js';
import { BookingRescheduleController } from '../workflows/adapters/in/http/booking-reschedule.controller.js';
import { CancelBooking } from '../workflows/application/use-cases/cancel-booking.js';
import { RescheduleBooking } from '../workflows/application/use-cases/reschedule-booking.js';
import { CrmBookingReadsController } from './crm-booking-reads.controller.js';
import { CrmBookingViews } from './crm-booking-views.js';

async function isAdmin(
  authority: AdminAuthority,
  scope: TransactionScope,
  context: TenantContext,
) {
  try {
    await authority.requireAdminInScope(scope, context);
    return true;
  } catch (error) {
    if (error instanceof AdminOnlyError) return false;
    throw error;
  }
}

@Module({
  imports: [BookingsModule, CatalogModule, DatabaseModule, TenantsModule],
  controllers: [
    FreeSlotsController,
    CrmBookingReadsController,
    BookingHistoryController,
    BookingCancellationController,
    BookingRescheduleController,
    BookingOutcomeController,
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
    { provide: BOOKING_OUTCOME_CONTEXT, useExisting: TENANT_REQUEST_CONTEXT },
    { provide: BOOKING_OUTCOME_DETAIL, useExisting: CrmBookingViews },
    {
      provide: DrizzleBookingCancellationRepository,
      useFactory: (database: DatabaseConnection) =>
        new DrizzleBookingCancellationRepository(database),
      inject: [DATABASE_CONNECTION],
    },
    {
      provide: CancelBooking,
      useFactory: (
        permissions: PermissionChecker,
        transactions: TransactionRunner,
        repository: DrizzleBookingCancellationRepository,
        authority: AdminAuthority,
      ) =>
        new CancelBooking(
          permissions,
          transactions,
          repository,
          (scope, context) => isAdmin(authority, scope, context),
        ),
      inject: [
        PERMISSION_CHECKER,
        TRANSACTION_RUNNER,
        DrizzleBookingCancellationRepository,
        ADMIN_AUTHORITY,
      ],
    },
    {
      provide: RescheduleBooking,
      useFactory: (
        permissions: PermissionChecker,
        transactions: TransactionRunner,
        repository: DrizzleBookingCancellationRepository,
        claims: BookingClaimPreparer,
        policies: BookedPairPolicyReader,
        views: CrmBookingViews,
        authority: AdminAuthority,
      ) =>
        new RescheduleBooking(
          permissions,
          transactions,
          new DrizzleBookingRescheduleRepository(repository),
          claims,
          policies,
          views,
          (scope, context) => isAdmin(authority, scope, context),
        ),
      inject: [
        PERMISSION_CHECKER,
        TRANSACTION_RUNNER,
        DrizzleBookingCancellationRepository,
        BOOKING_CLAIM_PREPARER,
        BOOKED_PAIR_POLICY_READER,
        CrmBookingViews,
        ADMIN_AUTHORITY,
      ],
    },
    {
      provide: BookingOutcomes,
      useFactory: (
        permissions: PermissionChecker,
        transactions: TransactionRunner,
      ) =>
        new BookingOutcomes(
          permissions,
          transactions,
          new DrizzleBookingOutcomeRepository(),
        ),
      inject: [PERMISSION_CHECKER, TRANSACTION_RUNNER],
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
