import { Module } from '@nestjs/common';
import { DatabaseModule } from '../../database/database.module.js';
import {
  TRANSACTION_RUNNER,
  type TransactionRunner,
} from '../../platform/transactions/transaction-runner.js';
import {
  BOOKING_CATALOG_NAMES_READER,
  type BookingCatalogNamesReader,
} from '../catalog/contracts/booking-catalog-names-reader.js';
import {
  CATALOG_AVAILABILITY_READER,
  type CatalogAvailabilityReader,
} from '../catalog/contracts/catalog-availability-reader.js';
import {
  EFFECTIVE_BOOKING_POLICY_READER,
  type EffectiveBookingPolicyReader,
} from '../catalog/contracts/effective-booking-policy-reader.js';
import {
  EFFECTIVE_RESOURCE_WINDOWS_READER,
  type EffectiveResourceWindowsReader,
} from '../catalog/contracts/effective-resource-windows-reader.js';
import { CatalogModule } from '../catalog/index.js';
import {
  TENANT_TIMEZONE_READER,
  type TenantTimezoneReader,
} from '../tenants/contracts/tenant-timezone-reader.js';
import {
  TENANT_RESOURCE_ASSIGNMENT,
  type TenantResourceAssignment,
} from '../tenants/contracts/tenant-resource-assignment.js';
import { TenantsModule } from '../tenants/index.js';
import { DrizzleActiveSlotClaimsReader } from './adapters/out/persistence/drizzle-active-slot-claims-reader.js';
import { DrizzleBookingCreationRepository } from './adapters/out/persistence/drizzle-booking-creation-repository.js';
import { DrizzleBookingReadRepository } from './adapters/out/persistence/drizzle-booking-read-repository.js';
import { DrizzleBookingOperationStore } from './adapters/out/persistence/drizzle-booking-operation-store.js';
import type { BookingCreationRepository } from './application/ports/booking-creation-repository.js';
import { CreateCrmBookingOccupancy } from './application/use-cases/create-crm-booking-occupancy.js';
import { ReadCustomerBookingProfile } from './application/use-cases/read-customer-booking-profile.js';
import { ListOwnBookings } from './application/use-cases/list-own-bookings.js';
import { ManageResourceAssignment } from './application/use-cases/manage-resource-assignment.js';
import { PrepareBookingClaim } from './application/use-cases/prepare-booking-claim.js';
import { ReadAvailability } from './application/use-cases/read-availability.js';
import { ReadBookings } from './application/use-cases/read-bookings.js';
import { AVAILABILITY_READER } from './contracts/availability-reader.js';
import { ACTIVE_HOLD_READER } from './contracts/active-hold-reader.js';
import { ACTIVE_SLOT_CLAIMS_READER } from './contracts/active-slot-claims-reader.js';
import { BOOKING_CLAIM_PREPARER } from './contracts/booking-claim-preparer.js';
import {
  BOOKING_NO_SHOW_COUNTS,
  BOOKING_READS,
} from './contracts/booking-reads.js';
import { CUSTOMER_BOOKING_INDICATORS } from './contracts/customer-booking-indicators.js';
import { CUSTOMER_BOOKING_PROFILE_READER } from './contracts/customer-booking-profile.js';
import {
  OWN_BOOKINGS_READER,
  type OwnBookingsReader,
} from './contracts/own-bookings.js';
import { CONVERSATIONAL_HOLD_WRITER } from './contracts/conversational-hold-writer.js';
import { BOOKING_OPERATION_STORE } from './contracts/booking-operation-store.js';
import { PENDING_BOOKING_NOTICES } from './contracts/pending-booking-notices.js';
import { CRM_BOOKING_OCCUPANCY } from './contracts/crm-booking-occupancy.js';

@Module({
  imports: [CatalogModule, DatabaseModule, TenantsModule],
  providers: [
    {
      provide: ManageResourceAssignment,
      useFactory: (settings: TenantResourceAssignment) =>
        new ManageResourceAssignment(settings),
      inject: [TENANT_RESOURCE_ASSIGNMENT],
    },
    DrizzleActiveSlotClaimsReader,
    {
      provide: ACTIVE_SLOT_CLAIMS_READER,
      useExisting: DrizzleActiveSlotClaimsReader,
    },
    {
      provide: AVAILABILITY_READER,
      useFactory: (
        transactions: TransactionRunner,
        catalog: CatalogAvailabilityReader,
        timeZones: TenantTimezoneReader,
        policies: EffectiveBookingPolicyReader,
        windows: EffectiveResourceWindowsReader,
        claims: DrizzleActiveSlotClaimsReader,
      ) =>
        new ReadAvailability(
          transactions,
          catalog,
          timeZones,
          policies,
          windows,
          claims,
        ),
      inject: [
        TRANSACTION_RUNNER,
        CATALOG_AVAILABILITY_READER,
        TENANT_TIMEZONE_READER,
        EFFECTIVE_BOOKING_POLICY_READER,
        EFFECTIVE_RESOURCE_WINDOWS_READER,
        DrizzleActiveSlotClaimsReader,
      ],
    },
    DrizzleBookingCreationRepository,
    {
      provide: CONVERSATIONAL_HOLD_WRITER,
      useExisting: DrizzleBookingCreationRepository,
    },
    DrizzleBookingReadRepository,
    DrizzleBookingOperationStore,
    {
      provide: BOOKING_OPERATION_STORE,
      useExisting: DrizzleBookingOperationStore,
    },
    {
      provide: PENDING_BOOKING_NOTICES,
      useExisting: DrizzleBookingOperationStore,
    },
    {
      provide: ACTIVE_HOLD_READER,
      useExisting: DrizzleBookingReadRepository,
    },
    {
      provide: BOOKING_NO_SHOW_COUNTS,
      useExisting: DrizzleBookingReadRepository,
    },
    {
      provide: CUSTOMER_BOOKING_INDICATORS,
      useExisting: DrizzleBookingReadRepository,
    },
    {
      provide: BOOKING_CLAIM_PREPARER,
      useFactory: (
        catalog: CatalogAvailabilityReader,
        policies: EffectiveBookingPolicyReader,
        windows: EffectiveResourceWindowsReader,
        claims: DrizzleActiveSlotClaimsReader,
        bookings: BookingCreationRepository,
        settings: TenantResourceAssignment,
      ) =>
        new PrepareBookingClaim(
          catalog,
          policies,
          windows,
          claims,
          bookings,
          settings,
        ),
      inject: [
        CATALOG_AVAILABILITY_READER,
        EFFECTIVE_BOOKING_POLICY_READER,
        EFFECTIVE_RESOURCE_WINDOWS_READER,
        DrizzleActiveSlotClaimsReader,
        DrizzleBookingCreationRepository,
        TENANT_RESOURCE_ASSIGNMENT,
      ],
    },
    {
      provide: BOOKING_READS,
      useFactory: (repository: DrizzleBookingReadRepository) =>
        new ReadBookings(repository),
      inject: [DrizzleBookingReadRepository],
    },
    {
      provide: CUSTOMER_BOOKING_PROFILE_READER,
      useFactory: (
        repository: DrizzleBookingReadRepository,
        catalog: BookingCatalogNamesReader,
        ownBookings: OwnBookingsReader,
      ) => new ReadCustomerBookingProfile(repository, catalog, ownBookings),
      inject: [
        DrizzleBookingReadRepository,
        BOOKING_CATALOG_NAMES_READER,
        OWN_BOOKINGS_READER,
      ],
    },
    {
      provide: OWN_BOOKINGS_READER,
      useFactory: (
        repository: DrizzleBookingReadRepository,
        names: BookingCatalogNamesReader,
      ) => new ListOwnBookings(repository, names),
      inject: [DrizzleBookingReadRepository, BOOKING_CATALOG_NAMES_READER],
    },
    {
      provide: CRM_BOOKING_OCCUPANCY,
      useFactory: (bookings: BookingCreationRepository) =>
        new CreateCrmBookingOccupancy(bookings),
      inject: [DrizzleBookingCreationRepository],
    },
  ],
  exports: [
    ManageResourceAssignment,
    ACTIVE_HOLD_READER,
    ACTIVE_SLOT_CLAIMS_READER,
    BOOKING_OPERATION_STORE,
    CONVERSATIONAL_HOLD_WRITER,
    PENDING_BOOKING_NOTICES,
    AVAILABILITY_READER,
    BOOKING_CLAIM_PREPARER,
    CRM_BOOKING_OCCUPANCY,
    BOOKING_READS,
    BOOKING_NO_SHOW_COUNTS,
    CUSTOMER_BOOKING_INDICATORS,
    OWN_BOOKINGS_READER,
    CUSTOMER_BOOKING_PROFILE_READER,
  ],
})
export class BookingsModule {}
