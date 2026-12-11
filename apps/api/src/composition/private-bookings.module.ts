import { type DynamicModule, Module } from '@nestjs/common';
import { tenants, type DatabaseConnection } from '@agendoxa/database';
import { eq } from 'drizzle-orm';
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
import { DrizzlePrivateRemainder } from '../modules/bookings/adapters/out/persistence/drizzle-private-remainder.js';
import { BookingOutcomes } from '../modules/bookings/application/use-cases/booking-outcomes.js';
import {
  BOOKING_CLAIM_PREPARER,
  type BookingClaimPreparer,
} from '../modules/bookings/contracts/booking-claim-preparer.js';
import {
  CRM_BOOKING_OCCUPANCY,
  type CrmBookingOccupancy,
} from '../modules/bookings/contracts/crm-booking-occupancy.js';
import { BookingsModule } from '../modules/bookings/index.js';
import {
  BOOKED_PAIR_POLICY_READER,
  type BookedPairPolicyReader,
} from '../modules/catalog/contracts/effective-booking-policy-reader.js';
import { CatalogModule } from '../modules/catalog/index.js';
import { CustomersModule } from '../modules/customers/index.js';
import { DrizzleCrmBookingCustomers } from '../modules/customers/adapters/out/persistence/drizzle-crm-booking-customers.js';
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
import { tenantTransactionOf } from '../platform/transactions/drizzle-transaction-runner.js';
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
import { RemainderWalkInController } from '../workflows/adapters/in/http/remainder-walk-in.controller.js';
import { CancelBooking } from '../workflows/application/use-cases/cancel-booking.js';
import { CreateCrmBooking } from '../workflows/application/use-cases/create-crm-booking.js';
import { CreatePreparedCrmBooking } from '../workflows/application/use-cases/create-prepared-crm-booking.js';
import { CreateRemainderWalkIn } from '../workflows/application/use-cases/create-remainder-walk-in.js';
import { RescheduleBooking } from '../workflows/application/use-cases/reschedule-booking.js';
import { CrmAgendaController } from './crm-agenda.controller.js';
import { CrmBookingCreateController } from './crm-booking-create.controller.js';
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

async function readCollectionMode(scope: TransactionScope, tenantId: string) {
  const [tenant] = await tenantTransactionOf(scope, tenantId)
    .select({ mode: tenants.collectionMode })
    .from(tenants)
    .where(eq(tenants.id, tenantId));
  if (!tenant) throw new Error('Booking tenant is missing');
  return tenant.mode;
}

@Module({
  imports: [
    BookingsModule,
    CatalogModule,
    CustomersModule,
    DatabaseModule,
    TenantsModule,
  ],
  controllers: [
    FreeSlotsController,
    CrmAgendaController,
    CrmBookingReadsController,
    CrmBookingCreateController,
    BookingHistoryController,
    BookingCancellationController,
    BookingRescheduleController,
    BookingOutcomeController,
    RemainderWalkInController,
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
    {
      provide: DrizzleCrmBookingCustomers,
      // No persisted customer restrictions exist until CLI-01.
      useFactory: () => new DrizzleCrmBookingCustomers(async () => 'NONE'),
    },
    {
      provide: CreatePreparedCrmBooking,
      useFactory: (
        permissions: PermissionChecker,
        transactions: TransactionRunner,
        occupancy: CrmBookingOccupancy,
        claims: BookingClaimPreparer,
      ) =>
        new CreatePreparedCrmBooking(
          permissions,
          transactions,
          occupancy,
          claims,
        ),
      inject: [
        PERMISSION_CHECKER,
        TRANSACTION_RUNNER,
        CRM_BOOKING_OCCUPANCY,
        BOOKING_CLAIM_PREPARER,
      ],
    },
    {
      provide: CreateCrmBooking,
      useFactory: (
        customers: DrizzleCrmBookingCustomers,
        crmBooking: CreatePreparedCrmBooking,
        views: CrmBookingViews,
      ) =>
        new CreateCrmBooking(
          customers,
          crmBooking,
          readCollectionMode,
          (scope, tenantId, bookingId) =>
            views.getInScope(scope, tenantId, bookingId),
        ),
      inject: [
        DrizzleCrmBookingCustomers,
        CreatePreparedCrmBooking,
        CrmBookingViews,
      ],
    },
    {
      provide: CreateRemainderWalkIn,
      useFactory: (
        permissions: PermissionChecker,
        transactions: TransactionRunner,
        bookings: DrizzleBookingCancellationRepository,
        customers: DrizzleCrmBookingCustomers,
        crmBooking: CreatePreparedCrmBooking,
        views: CrmBookingViews,
      ) =>
        new CreateRemainderWalkIn(
          permissions,
          transactions,
          customers,
          new DrizzlePrivateRemainder(bookings),
          crmBooking,
          readCollectionMode,
          (scope, tenantId, bookingId) =>
            views.getInScope(scope, tenantId, bookingId),
        ),
      inject: [
        PERMISSION_CHECKER,
        TRANSACTION_RUNNER,
        DrizzleBookingCancellationRepository,
        DrizzleCrmBookingCustomers,
        CreatePreparedCrmBooking,
        CrmBookingViews,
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
