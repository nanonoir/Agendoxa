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
import {
  SERVICE_RESOURCE_COMPATIBILITY,
  type ServiceResourceCompatibility,
} from '../catalog/contracts/service-resource-compatibility.js';
import { CatalogModule } from '../catalog/index.js';
import {
  TENANT_TIMEZONE_READER,
  type TenantTimezoneReader,
} from '../tenants/contracts/tenant-timezone-reader.js';
import { TenantsModule } from '../tenants/index.js';
import { DrizzleActiveSlotClaimsReader } from './adapters/out/persistence/drizzle-active-slot-claims-reader.js';
import { DrizzleBookingCreationRepository } from './adapters/out/persistence/drizzle-booking-creation-repository.js';
import { DrizzleBookingReadRepository } from './adapters/out/persistence/drizzle-booking-read-repository.js';
import type { BookingCreationRepository } from './application/ports/booking-creation-repository.js';
import { CreateCrmBookingOccupancy } from './application/use-cases/create-crm-booking-occupancy.js';
import { ListOwnBookings } from './application/use-cases/list-own-bookings.js';
import { ReadAvailability } from './application/use-cases/read-availability.js';
import { ReadBookings } from './application/use-cases/read-bookings.js';
import { AVAILABILITY_READER } from './contracts/availability-reader.js';
import { BOOKING_READS } from './contracts/booking-reads.js';
import { OWN_BOOKINGS_READER } from './contracts/own-bookings.js';
import { CRM_BOOKING_OCCUPANCY } from './contracts/crm-booking-occupancy.js';

@Module({
  imports: [CatalogModule, DatabaseModule, TenantsModule],
  providers: [
    DrizzleActiveSlotClaimsReader,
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
    DrizzleBookingReadRepository,
    {
      provide: BOOKING_READS,
      useFactory: (repository: DrizzleBookingReadRepository) =>
        new ReadBookings(repository),
      inject: [DrizzleBookingReadRepository],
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
      useFactory: (
        catalog: ServiceResourceCompatibility,
        windows: EffectiveResourceWindowsReader,
        bookings: BookingCreationRepository,
      ) => new CreateCrmBookingOccupancy(catalog, windows, bookings),
      inject: [
        SERVICE_RESOURCE_COMPATIBILITY,
        EFFECTIVE_RESOURCE_WINDOWS_READER,
        DrizzleBookingCreationRepository,
      ],
    },
  ],
  exports: [
    AVAILABILITY_READER,
    CRM_BOOKING_OCCUPANCY,
    BOOKING_READS,
    OWN_BOOKINGS_READER,
  ],
})
export class BookingsModule {}
