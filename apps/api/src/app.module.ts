import { Module } from '@nestjs/common';
import { AppController } from './app.controller.js';
import { DatabaseModule } from './database/database.module.js';
import { AgentModule } from './modules/agent/index.js';
import { BookingsModule } from './modules/bookings/index.js';
import { CatalogModule } from './modules/catalog/index.js';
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
export class AppModule {}
