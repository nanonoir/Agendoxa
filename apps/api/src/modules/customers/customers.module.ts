import { Module } from '@nestjs/common';
import { DatabaseModule } from '../../database/database.module.js';
import { DrizzleCustomerProfileReader } from './adapters/out/persistence/drizzle-customer-profile-reader.js';
import { CUSTOMER_PROFILE_READER } from './contracts/customer-profile-reader.js';

@Module({
  imports: [DatabaseModule],
  providers: [
    {
      provide: CUSTOMER_PROFILE_READER,
      useClass: DrizzleCustomerProfileReader,
    },
  ],
  exports: [CUSTOMER_PROFILE_READER],
})
export class CustomersModule {}
