import { Module } from '@nestjs/common';
import { AppController } from './app.controller.js';
import { DatabaseModule } from './database/database.module.js';
import { AgentModule } from './modules/agent/index.js';
import { CatalogModule } from './modules/catalog/index.js';

@Module({
  imports: [DatabaseModule, AgentModule, CatalogModule],
  controllers: [AppController],
})
export class AppModule {}
