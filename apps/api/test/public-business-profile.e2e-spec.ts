import { Test } from '@nestjs/testing';
import type { INestApplication } from '@nestjs/common';
import { publicBusinessProfileSchema } from '@agendoxa/shared';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { AppModule } from '../src/app.module.js';
import {
  PUBLIC_REGULAR_HOURS_SOURCE,
  PUBLIC_WHATSAPP_LINKS_SOURCE,
  PublicBusinessProfileModule,
} from '../src/composition/public-business-profile.module.js';
import { DATABASE_CONNECTION } from '../src/database/database.module.js';
import {
  PUBLIC_TENANT_PROFILE_READER,
  type PublicTenantProfileReader,
} from '../src/modules/tenants/contracts/public-tenant-profile.js';
import { configureHttp } from '../src/platform/http/configure-http.js';

// SYNTHETIC sources only exercise the composer and HTTP boundary. They are not
// evidence of the real CAT-02 hours reader or the MSG-04 WhatsApp projection.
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

  it('is not exposed by the default application module', async () => {
    const moduleFixture = await Test.createTestingModule({
      imports: [AppModule],
    })
      .overrideProvider(DATABASE_CONNECTION)
      .useValue({})
      .compile();
    const app = moduleFixture.createNestApplication<INestApplication<App>>();
    configureHttp(app);
    await app.init();
    try {
      await request(app.getHttpServer())
        .get('/api/v1/public/businesses/demo-barber')
        .expect(404);
    } finally {
      await app.close();
    }
  });
});
