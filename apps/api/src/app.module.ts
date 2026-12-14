import { type DynamicModule, Module } from '@nestjs/common';
import { AppController } from './app.controller.js';
import { messagingPublicWhatsappLinks } from './composition/messaging-public-whatsapp-links.js';
import { PrivateBookingsModule } from './composition/private-bookings.module.js';
import { PrivateCustomersModule } from './composition/private-customers.module.js';
import { PrivateNoticesModule } from './composition/private-notices.module.js';
import { PrivateCatalogModule } from './composition/private-catalog.module.js';
import { PrivateTenantProfileModule } from './composition/private-tenant-profile.module.js';
import { PublicBusinessProfileModule } from './composition/public-business-profile.module.js';
import { DatabaseModule } from './database/database.module.js';
import { AgentModule } from './modules/agent/index.js';
import { BookingsModule } from './modules/bookings/index.js';
import { CatalogModule } from './modules/catalog/index.js';
import { CustomersModule } from './modules/customers/index.js';
import {
  IdentityModule,
  type IdentityConfig,
} from './modules/identity/index.js';
import { MessagingModule } from './modules/messaging/index.js';
import { JobsModule } from './platform/jobs/jobs.module.js';
import { HoldLifecycleModule } from './workflows/hold-lifecycle.module.js';
import { MessagingAgentWorkflowModule } from './workflows/messaging/messaging-agent-workflow.module.js';

@Module({
  imports: [
    DatabaseModule,
    JobsModule,
    AgentModule,
    CatalogModule,
    BookingsModule,
    CustomersModule,
    MessagingModule,
    HoldLifecycleModule,
    MessagingAgentWorkflowModule,
    // Public landing read: it never depends on the Identity runtime config.
    PublicBusinessProfileModule.register({
      imports: [MessagingModule],
      providers: [messagingPublicWhatsappLinks],
    }),
  ],
  controllers: [AppController],
})
export class AppModule {
  /**
   * The runtime entry point. With `identity` it adds the CRM session and private
   * routes through one `IdentityModule` instance; without it the
   * app is exactly `AppModule`. Tests keep importing `AppModule` directly.
   */
  static register(identity: IdentityConfig | null): DynamicModule {
    // All private compositions import the same Identity instance.
    const identityModule = identity ? IdentityModule.register(identity) : null;
    return {
      module: AppModule,
      imports: identityModule
        ? [
            PrivateBookingsModule.register(identityModule),
            PrivateCustomersModule.register(identityModule),
            PrivateNoticesModule.register(identityModule),
            PrivateCatalogModule.register(identityModule),
            PrivateTenantProfileModule.register(identityModule),
          ]
        : [],
    };
  }
}
