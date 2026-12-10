import type { Provider } from '@nestjs/common';
import { ChannelConnectionsService } from '../modules/messaging/index.js';
import {
  PUBLIC_WHATSAPP_LINKS_SOURCE,
  type PublicWhatsappLinksSource,
} from './public-business-profile.module.js';

/**
 * Feeds the profile's WhatsApp links from the MSG-04 reader. Messaging alone
 * decides which connections are public and operational; this only adapts the
 * shape, and a failed read propagates.
 */
export const messagingPublicWhatsappLinks: Provider = {
  provide: PUBLIC_WHATSAPP_LINKS_SOURCE,
  inject: [ChannelConnectionsService],
  useFactory: (
    connections: ChannelConnectionsService,
  ): PublicWhatsappLinksSource => ({
    findPublicLinks: async (tenantId) =>
      (await connections.listPublicWhatsappLinks(tenantId)).items,
  }),
};
