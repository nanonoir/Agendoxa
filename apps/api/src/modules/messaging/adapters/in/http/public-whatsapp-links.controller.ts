// Public landing WhatsApp links endpoint (MSG-04 #113, WEB-01, BR-CH-02).
// Returns ONLY public, active, operational (CONNECTED) connections.
// Resource view includes GENERAL + covering RESOURCE links; general view
// labels restricted links without selecting one for the visitor.

import {
  Controller,
  Get,
  Header,
  Inject,
  NotFoundException,
  Param,
  Query,
} from '@nestjs/common';
import {
  publicWhatsappLinkListSchema,
  slugSchema,
  uuidSchema,
} from '@agendoxa/shared';
import { parseRequest } from '../../../../../platform/http/request-validation.js';
import {
  PUBLIC_TENANT_LOOKUP,
  type PublicTenantLookup,
} from '../../../../tenants/contracts/public-tenant-lookup.js';
import { ChannelConnectionsService } from '../../../application/use-cases/channel-connections.service.js';

@Controller('public/businesses/:slug/whatsapp-links')
export class PublicWhatsappLinksController {
  constructor(
    @Inject(PUBLIC_TENANT_LOOKUP)
    private readonly tenants: PublicTenantLookup,
    @Inject(ChannelConnectionsService)
    private readonly connections: ChannelConnectionsService,
  ) {}

  @Get()
  @Header('Cache-Control', 'public, max-age=300')
  async listPublicLinks(
    @Param('slug') rawSlug: string,
    @Query('resourceId') rawResourceId?: string,
  ) {
    const slug = parseRequest(slugSchema, rawSlug, '/slug');
    const resourceId =
      rawResourceId !== undefined && rawResourceId.length > 0
        ? parseRequest(uuidSchema, rawResourceId, '/resourceId')
        : undefined;

    const tenant = await this.tenants.findBySlug(slug);
    if (!tenant) {
      throw new NotFoundException();
    }

    const result = await this.connections.listPublicWhatsappLinks(
      tenant.tenantId,
      resourceId,
    );
    return publicWhatsappLinkListSchema.parse(result);
  }
}
