import { type DynamicModule, Module } from '@nestjs/common';
import { BookingsModule } from '../modules/bookings/index.js';
import { CustomersModule } from '../modules/customers/index.js';
import { CrmCustomerReadsController } from './crm-customer-reads.controller.js';
import { CrmCustomerWritesController } from './crm-customer-writes.controller.js';
import { TenantsModule } from '../modules/tenants/index.js';
import { httpIdempotencyProvider } from '../platform/http/idempotency/index.js';
import { CrmCustomerViews } from './crm-customer-views.js';

@Module({
  imports: [CustomersModule, BookingsModule, TenantsModule],
  controllers: [CrmCustomerReadsController, CrmCustomerWritesController],
  providers: [CrmCustomerViews, httpIdempotencyProvider],
})
export class PrivateCustomersModule {
  static register(identity: DynamicModule): DynamicModule {
    return { module: PrivateCustomersModule, imports: [identity] };
  }
}
