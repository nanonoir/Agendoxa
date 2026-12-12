import { type DynamicModule, Module } from '@nestjs/common';
import { BookingsModule } from '../modules/bookings/index.js';
import { CustomersModule } from '../modules/customers/index.js';
import { CrmCustomerReadsController } from './crm-customer-reads.controller.js';
import { CrmCustomerViews } from './crm-customer-views.js';

@Module({
  imports: [CustomersModule, BookingsModule],
  controllers: [CrmCustomerReadsController],
  providers: [CrmCustomerViews],
})
export class PrivateCustomersModule {
  static register(identity: DynamicModule): DynamicModule {
    return { module: PrivateCustomersModule, imports: [identity] };
  }
}
