import { Test } from '@nestjs/testing';
import { type INestApplication, Logger } from '@nestjs/common';
import { publicBusinessProfileSchema } from '@agendoxa/shared';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { afterAll, beforeAll, vi } from 'vitest';
import { AppModule } from '../src/app.module.js';
import {
  PUBLIC_REGULAR_HOURS_SOURCE,
  PUBLIC_WHATSAPP_LINKS_SOURCE,
  PublicBusinessProfileModule,
} from '../src/composition/public-business-profile.module.js';
import { DATABASE_CONNECTION } from '../src/database/database.module.js';
import { ChannelConnectionsService } from '../src/modules/messaging/index.js';
import {
  PUBLIC_TENANT_PROFILE_READER,
  type PublicTenantProfileReader,
} from '../src/modules/tenants/contracts/public-tenant-profile.js';
import { configureHttp } from '../src/platform/http/configure-http.js';

// SYNTHETIC sources only exercise the composer and HTTP boundary. The real
// readers are covered by public-business-profile.integration-spec.ts.
const reader: PublicTenantProfileReader = {
  findBaseBySlug: (slug) =>
    Promise.resolve(
      slug === 'demo-barber'
        ? {
            tenantId: '00000000-0000-4000-8000-000000000100',
            name: 'Demo',
            slug,
            timezone: 'UTC',
            branding: null,
          }
        : null,
    ),
};

describe('GET /api/v1/public/businesses/:slug (composer boundary)', () => {
  let app: INestApplication<App>;

  beforeEach(async () => {
    const moduleFixture = await Test.createTestingModule({
      imports: [
        PublicBusinessProfileModule.register({
          providers: [
            {
              provide: PUBLIC_REGULAR_HOURS_SOURCE,
              useValue: {
                findRegularHours: () =>
                  Promise.resolve([
                    { weekday: 'MONDAY', startTime: '09:00', endTime: '17:00' },
                  ]),
              },
            },
            {
              provide: PUBLIC_WHATSAPP_LINKS_SOURCE,
              useValue: {
                findPublicLinks: () =>
                  Promise.resolve([
                    {
                      url: 'https://wa.me/5490000000001',
                      scope: 'GENERAL',
                      resources: [],
                    },
                  ]),
              },
            },
          ],
        }),
      ],
    })
      .overrideProvider(DATABASE_CONNECTION)
      .useValue({})
      .overrideProvider(PUBLIC_TENANT_PROFILE_READER)
      .useValue(reader)
      .compile();
    app = moduleFixture.createNestApplication();
    configureHttp(app);
    await app.init();
  });

  afterEach(async () => {
    await app.close();
  });

  it('composes the contract profile with the public cache policy', async () => {
    const response = await request(app.getHttpServer())
      .get('/api/v1/public/businesses/demo-barber')
      .expect(200)
      .expect('Cache-Control', 'public, max-age=300');
    expect(publicBusinessProfileSchema.parse(response.body)).toEqual(
      response.body,
    );
    expect(response.body).toMatchObject({
      slug: 'demo-barber',
      location: null,
      regularHours: [{ weekday: 'MONDAY' }],
    });
  });

  it('answers 404 for an unknown slug and 400 outside the contract', async () => {
    await request(app.getHttpServer())
      .get('/api/v1/public/businesses/unknown')
      .expect(404)
      .expect('Content-Type', /application\/problem\+json/);
    await request(app.getHttpServer())
      .get('/api/v1/public/businesses/Not_A_Slug')
      .expect(400);
  });
});

describe('public business profile exposure', () => {
  it('refuses to mount without the real WhatsApp source', () => {
    expect(() =>
      PublicBusinessProfileModule.register({
        providers: [{ provide: PUBLIC_REGULAR_HOURS_SOURCE, useValue: {} }],
      }),
    ).toThrow(/PUBLIC_WHATSAPP_LINKS_SOURCE/);
    expect(() =>
      PublicBusinessProfileModule.register({ providers: [] }),
    ).toThrow(/PUBLIC_WHATSAPP_LINKS_SOURCE/);
  });
});

// The default `AppModule`: only the three owners' reads are replaced, so the
// route, the Messaging adapter and the HTTP boundary are the real ones.
describe('GET /api/v1/public/businesses/:slug (default application)', () => {
  let app: INestApplication<App>;
  const listPublicWhatsappLinks = vi.fn();

  beforeAll(async () => {
    vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    const moduleFixture = await Test.createTestingModule({
      imports: [AppModule],
    })
      .overrideProvider(DATABASE_CONNECTION)
      .useValue({})
      .overrideProvider(PUBLIC_TENANT_PROFILE_READER)
      .useValue(reader)
      .overrideProvider(PUBLIC_REGULAR_HOURS_SOURCE)
      .useValue({ findRegularHours: () => Promise.resolve([]) })
      .overrideProvider(ChannelConnectionsService)
      .useValue({ listPublicWhatsappLinks })
      .compile();
    app = moduleFixture.createNestApplication<INestApplication<App>>();
    configureHttp(app);
    await app.init();
  });

  afterAll(async () => {
    vi.restoreAllMocks();
    await app.close();
  });

  it('is mounted and reads the links of the resolved tenant', async () => {
    listPublicWhatsappLinks.mockResolvedValueOnce({ items: [] });
    const response = await request(app.getHttpServer())
      .get('/api/v1/public/businesses/demo-barber')
      .expect(200)
      .expect('Cache-Control', 'public, max-age=300');
    expect(response.body).toMatchObject({ whatsappLinks: [] });
    expect(listPublicWhatsappLinks).toHaveBeenLastCalledWith(
      '00000000-0000-4000-8000-000000000100',
    );
  });

  it('answers an uncached error, never an empty list, when the read fails', async () => {
    listPublicWhatsappLinks.mockRejectedValueOnce(new Error('reader down'));
    const response = await request(app.getHttpServer())
      .get('/api/v1/public/businesses/demo-barber')
      .expect(500)
      .expect('Cache-Control', 'no-store')
      .expect('Content-Type', /application\/problem\+json/);
    expect(response.body).not.toHaveProperty('whatsappLinks');
    expect(JSON.stringify(response.body)).not.toContain('reader down');
  });

  it('does not cache the 404 of an unknown slug', async () => {
    await request(app.getHttpServer())
      .get('/api/v1/public/businesses/unknown')
      .expect(404)
      .expect('Cache-Control', 'no-store');
  });
});
