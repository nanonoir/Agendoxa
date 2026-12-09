import {
  type DynamicModule,
  Controller,
  Get,
  Header,
  Inject,
  Injectable,
  Module,
  NotFoundException,
  Param,
  type Provider,
} from '@nestjs/common';
import {
  publicBusinessProfileSchema,
  slugSchema,
  type PublicBusinessProfile,
  type PublicWhatsappLink,
  type WeeklyHours,
} from '@agendoxa/shared';
import { DatabaseModule } from '../database/database.module.js';
import { TenantsModule } from '../modules/tenants/index.js';
import {
  PUBLIC_TENANT_PROFILE_READER,
  type PublicTenantProfileReader,
} from '../modules/tenants/contracts/public-tenant-profile.js';
import { parseRequest } from '../platform/http/request-validation.js';

/**
 * Real tenant regular weekly hours (CAT-02 owner). Until a real reader exists
 * nothing may be mounted: an empty list would read as "closed all week".
 */
export interface PublicRegularHoursSource {
  findRegularHours(tenantId: string): Promise<WeeklyHours[]>;
}
export const PUBLIC_REGULAR_HOURS_SOURCE = Symbol(
  'PUBLIC_REGULAR_HOURS_SOURCE',
);

/**
 * Public, enabled and operational WhatsApp projection (MSG-01 API-DM-27 owner).
 * It returns only wa.me links and allowlisted resource references.
 */
export interface PublicWhatsappLinksSource {
  findPublicLinks(tenantId: string): Promise<PublicWhatsappLink[]>;
}
export const PUBLIC_WHATSAPP_LINKS_SOURCE = Symbol(
  'PUBLIC_WHATSAPP_LINKS_SOURCE',
);

/** Composes `getPublicBusiness` from the three owning modules' projections. */
@Injectable()
export class PublicBusinessProfileComposer {
  constructor(
    @Inject(PUBLIC_TENANT_PROFILE_READER)
    private readonly tenants: PublicTenantProfileReader,
    @Inject(PUBLIC_REGULAR_HOURS_SOURCE)
    private readonly hours: PublicRegularHoursSource,
    @Inject(PUBLIC_WHATSAPP_LINKS_SOURCE)
    private readonly whatsapp: PublicWhatsappLinksSource,
  ) {}

  async compose(slug: string): Promise<PublicBusinessProfile | null> {
    const base = await this.tenants.findBaseBySlug(slug);
    if (!base) return null;
    const [regularHours, whatsappLinks] = await Promise.all([
      this.hours.findRegularHours(base.tenantId),
      this.whatsapp.findPublicLinks(base.tenantId),
    ]);
    // Location is not stored yet (API-Q-01): the contract's null.
    return publicBusinessProfileSchema.parse({
      name: base.name,
      slug: base.slug,
      timezone: base.timezone,
      branding: base.branding,
      location: null,
      whatsappLinks,
      regularHours,
    });
  }
}

@Controller('public/businesses/:slug')
export class PublicBusinessProfileController {
  constructor(
    @Inject(PublicBusinessProfileComposer)
    private readonly composer: PublicBusinessProfileComposer,
  ) {}

  @Get()
  @Header('Cache-Control', 'public, max-age=300')
  async get(@Param('slug') rawSlug: string): Promise<PublicBusinessProfile> {
    const slug = parseRequest(slugSchema, rawSlug, '/slug');
    const profile = await this.composer.compose(slug);
    if (!profile) throw new NotFoundException();
    return profile;
  }
}

/**
 * `getPublicBusiness` composition. `AppModule` does not register it: it
 * needs the real regular hours and operational WhatsApp projections, so
 * `register` throws unless both sources are supplied. No source defaults to
 * an empty list, and no default route is exposed.
 */
@Module({})
export class PublicBusinessProfileModule {
  static register(sources: {
    imports?: NonNullable<DynamicModule['imports']>;
    providers: Provider[];
  }): DynamicModule {
    const provided = new Set(
      sources.providers.map((p) =>
        typeof p === 'object' && 'provide' in p ? p.provide : undefined,
      ),
    );
    for (const token of [
      PUBLIC_REGULAR_HOURS_SOURCE,
      PUBLIC_WHATSAPP_LINKS_SOURCE,
    ]) {
      if (!provided.has(token)) {
        throw new Error(
          `PublicBusinessProfileModule needs a real ${token.description}`,
        );
      }
    }
    return {
      module: PublicBusinessProfileModule,
      imports: [DatabaseModule, TenantsModule, ...(sources.imports ?? [])],
      controllers: [PublicBusinessProfileController],
      providers: [...sources.providers, PublicBusinessProfileComposer],
    };
  }
}
