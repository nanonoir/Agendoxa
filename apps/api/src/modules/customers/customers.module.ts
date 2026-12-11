import { Module } from '@nestjs/common';
import { DatabaseModule } from '../../database/database.module.js';
import { DrizzleCustomerDeletionRequestRecorder } from './adapters/out/persistence/drizzle-customer-deletion-request-recorder.js';
import { DrizzleCustomerProfileReader } from './adapters/out/persistence/drizzle-customer-profile-reader.js';
import { CUSTOMER_DELETION_REQUEST_RECORDER } from './contracts/customer-deletion-request-recorder.js';
import { CUSTOMER_NAMES_READER } from './contracts/customer-names-reader.js';
import { CUSTOMER_PROFILE_READER } from './contracts/customer-profile-reader.js';

@Module({
  imports: [DatabaseModule],
  providers: [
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
    CUSTOMER_NAMES_READER,
    CUSTOMER_PROFILE_READER,
    CUSTOMER_DELETION_REQUEST_RECORDER,
  ],
})
export class CustomersModule {}
