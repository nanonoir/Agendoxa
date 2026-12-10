import { type DynamicModule, Module } from '@nestjs/common';
import { AppController } from './app.controller.js';
import { PrivateCatalogModule } from './composition/private-catalog.module.js';
import { DatabaseModule } from './database/database.module.js';
import { AgentModule } from './modules/agent/index.js';
import { BookingsModule } from './modules/bookings/index.js';
import { CatalogModule } from './modules/catalog/index.js';
import {
  IdentityModule,
  type IdentityConfig,
} from './modules/identity/index.js';
import { MessagingModule } from './modules/messaging/index.js';
import { JobsModule } from './platform/jobs/jobs.module.js';
import { MessagingAgentWorkflowModule } from './workflows/messaging/messaging-agent-workflow.module.js';

@Module({
  imports: [
    DatabaseModule,
    JobsModule,
    AgentModule,
    CatalogModule,
    BookingsModule,
    MessagingModule,
    MessagingAgentWorkflowModule,
  ],
  controllers: [AppController],
})
export class AppModule {
  /**
   * The runtime entry point. With `identity` it adds the CRM session routes and
   * the private catalog through one `IdentityModule` instance; without it the
   * app is exactly `AppModule`. Tests keep importing `AppModule` directly.
   */
  static register(identity: IdentityConfig | null): DynamicModule {
    return {
      module: AppModule,
      imports: identity
        ? [PrivateCatalogModule.register(IdentityModule.register(identity))]
        : [],
    };
  }
}
