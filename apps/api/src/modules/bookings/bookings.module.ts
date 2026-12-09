import { Module } from '@nestjs/common';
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
        bookings: BookingCreationRepository,
      ) => new CreateCrmBookingOccupancy(catalog, bookings),
      inject: [
        SERVICE_RESOURCE_COMPATIBILITY,
        DrizzleBookingCreationRepository,
      ],
    },
  ],
  exports: [CRM_BOOKING_OCCUPANCY],
})
export class BookingsModule {}
