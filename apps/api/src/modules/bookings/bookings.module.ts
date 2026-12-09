import { Module } from '@nestjs/common';
import {
  EFFECTIVE_RESOURCE_WINDOWS_READER,
  type EffectiveResourceWindowsReader,
} from '../catalog/contracts/effective-resource-windows-reader.js';
import {
  SERVICE_RESOURCE_COMPATIBILITY,
  type ServiceResourceCompatibility,
} from '../catalog/contracts/service-resource-compatibility.js';
import { CatalogModule } from '../catalog/index.js';
import { DrizzleBookingCreationRepository } from './adapters/out/persistence/drizzle-booking-creation-repository.js';
import type { BookingCreationRepository } from './application/ports/booking-creation-repository.js';
import { CreateCrmBookingOccupancy } from './application/use-cases/create-crm-booking-occupancy.js';
import { CRM_BOOKING_OCCUPANCY } from './contracts/crm-booking-occupancy.js';

@Module({
  imports: [CatalogModule],
  providers: [
    DrizzleBookingCreationRepository,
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
  exports: [CRM_BOOKING_OCCUPANCY],
})
export class BookingsModule {}
