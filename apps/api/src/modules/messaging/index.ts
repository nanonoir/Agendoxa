export { MessagingModule } from './messaging.module.js';
export {
  ChannelConnectionsService,
  MESSAGING_PERMISSIONS,
  toChannelConnectionDto,
} from './application/use-cases/channel-connections.service.js';
export * from './application/ports/index.js';
export * from './application/ports/channel-connection.repository.js';
export * from './application/ports/customer-identity.port.js';
export * from './application/ports/messaging-audit.port.js';
export * from './domain/messaging-errors.js';
