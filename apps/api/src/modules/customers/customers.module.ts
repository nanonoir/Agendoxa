import { Module } from '@nestjs/common';
import { DatabaseModule } from '../../database/database.module.js';
import { DrizzleCustomerIdentity } from './adapters/out/persistence/drizzle-customer-identity.js';
import { DrizzleCustomerDeletionRequestRecorder } from './adapters/out/persistence/drizzle-customer-deletion-request-recorder.js';
import { DrizzleCustomerProfileReader } from './adapters/out/persistence/drizzle-customer-profile-reader.js';
import { DrizzleCrmBookingCustomers } from './adapters/out/persistence/drizzle-crm-booking-customers.js';
import { DrizzleCustomerReads } from './adapters/out/persistence/drizzle-customer-reads.js';
import { DrizzleCustomerWrites } from './adapters/out/persistence/drizzle-customer-writes.js';
import { DrizzleCustomerRestrictions } from './adapters/out/persistence/drizzle-customer-restrictions.js';
import { CRM_BOOKING_CUSTOMERS } from './contracts/crm-booking-customers.js';
import {
  CUSTOMER_RESTRICTIONS,
  type CustomerRestrictions,
} from './contracts/customer-restrictions.js';
import { CUSTOMER_IDENTITY } from './contracts/customer-identity.js';
import { CUSTOMER_DELETION_REQUEST_RECORDER } from './contracts/customer-deletion-request-recorder.js';
import { CUSTOMER_NAMES_READER } from './contracts/customer-names-reader.js';
import { CUSTOMER_WRITES } from './contracts/customer-writes.js';
import { CUSTOMER_READS } from './contracts/customer-reads.js';
import { CUSTOMER_PROFILE_READER } from './contracts/customer-profile-reader.js';

@Module({
  imports: [DatabaseModule],
  providers: [
    { provide: CUSTOMER_IDENTITY, useClass: DrizzleCustomerIdentity },
    { provide: CUSTOMER_WRITES, useClass: DrizzleCustomerWrites },
    { provide: CUSTOMER_READS, useClass: DrizzleCustomerReads },
    { provide: CUSTOMER_RESTRICTIONS, useClass: DrizzleCustomerRestrictions },
    {
      provide: CRM_BOOKING_CUSTOMERS,
      useFactory: (restrictions: CustomerRestrictions) =>
        new DrizzleCrmBookingCustomers((scope, tenantId, customerId) =>
          restrictions.readActiveKind(scope, tenantId, customerId),
        ),
      inject: [CUSTOMER_RESTRICTIONS],
    },
    { provide: CUSTOMER_NAMES_READER, useExisting: CUSTOMER_PROFILE_READER },
    {
      provide: CUSTOMER_PROFILE_READER,
      useClass: DrizzleCustomerProfileReader,
    },
    {
      provide: CUSTOMER_DELETION_REQUEST_RECORDER,
      useClass: DrizzleCustomerDeletionRequestRecorder,
    },
  ],
  exports: [
    CUSTOMER_IDENTITY,
    CUSTOMER_WRITES,
    CUSTOMER_READS,
    CUSTOMER_RESTRICTIONS,
    CRM_BOOKING_CUSTOMERS,
    CUSTOMER_NAMES_READER,
    CUSTOMER_PROFILE_READER,
    CUSTOMER_DELETION_REQUEST_RECORDER,
  ],
})
export class CustomersModule {}
