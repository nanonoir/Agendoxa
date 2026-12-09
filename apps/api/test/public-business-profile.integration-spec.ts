import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createDatabase } from '@agendoxa/database';
import { publicBusinessProfileSchema } from '@agendoxa/shared';
import { type INestApplication, Logger } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  PUBLIC_REGULAR_HOURS_SOURCE,
  PUBLIC_WHATSAPP_LINKS_SOURCE,
  PublicBusinessProfileModule,
} from '../src/composition/public-business-profile.module.js';
import { DrizzlePublicTenantProfileReader } from '../src/modules/tenants/adapters/out/persistence/drizzle-public-tenant-profile-reader.js';
import { configureHttp } from '../src/platform/http/configure-http.js';

const rootEnv = fileURLToPath(new URL('../../../.env', import.meta.url));
if (existsSync(rootEnv)) process.loadEnvFile(rootEnv);

const testUrl = process.env.DATABASE_URL_TEST;
if (!testUrl || !new URL(testUrl).pathname.endsWith('_test')) {
  throw new Error(
    'DATABASE_URL_TEST must point to a dedicated database ending in _test.',
  );
}

const databaseName = `agendoxa_pubprofile_it_${randomUUID().replaceAll('-', '')}`;
const isolatedUrl = new URL(testUrl);
isolatedUrl.pathname = `/${databaseName}`;
const migrationsFolder = fileURLToPath(
  new URL('../../../packages/database/drizzle', import.meta.url),
);

describe('public business base lookup on PostgreSQL (IAM-05 #84)', () => {
  const admin = createDatabase(testUrl);
  const observer = createDatabase(isolatedUrl.toString());
  const tenantA = randomUUID();
  const tenantB = randomUUID();
  const hoursCalls: string[] = [];
  let created = false;
  let app: INestApplication<App>;

  beforeAll(async () => {
    for (const level of ['warn', 'error', 'log'] as const) {
      vi.spyOn(Logger.prototype, level).mockImplementation(() => undefined);
    }
    await admin.pool.query(`CREATE DATABASE "${databaseName}"`);
    created = true;
    await migrate(observer.db, { migrationsFolder });
    for (const [id, name, slug, branding] of [
      [tenantA, 'Negocio A', 'negocio-a', 'Marca A'],
      [tenantB, 'Negocio B', 'negocio-b', null],
    ]) {
      await observer.pool.query(
        "INSERT INTO tenants (id, name, slug, timezone, currency, branding) VALUES ($1, $2, $3, 'America/Argentina/Buenos_Aires', 'ARS', $4)",
        [id, name, slug, branding],
      );
    }

    vi.stubEnv('DATABASE_URL', isolatedUrl.toString());
    // SYNTHETIC sources: they only prove the composer boundary, not CAT-02 or
    // MSG-04 data. They record which tenant the base lookup selected.
    const module = await Test.createTestingModule({
      imports: [
        PublicBusinessProfileModule.register({
          providers: [
            {
              provide: PUBLIC_REGULAR_HOURS_SOURCE,
              useValue: {
                findRegularHours: (tenantId: string) => {
                  hoursCalls.push(tenantId);
                  return Promise.resolve([]);
                },
              },
            },
            {
              provide: PUBLIC_WHATSAPP_LINKS_SOURCE,
              useValue: { findPublicLinks: () => Promise.resolve([]) },
            },
          ],
        }),
      ],
    }).compile();
    app = module.createNestApplication<INestApplication<App>>();
    configureHttp(app);
    await app.init();
  }, 120_000);

  afterAll(async () => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    try {
      await app?.close();
      await observer.close();
      if (created) {
        await admin.pool.query(`DROP DATABASE "${databaseName}" WITH (FORCE)`);
      }
    } finally {
      await admin.close();
    }
  });

  it('projects only the allowlisted columns of the tenant owning the slug', async () => {
    const reader = new DrizzlePublicTenantProfileReader(observer.db);
    const base = await reader.findBaseBySlug('negocio-a');
    expect(base).toEqual({
      tenantId: tenantA,
      name: 'Negocio A',
      slug: 'negocio-a',
      timezone: 'America/Argentina/Buenos_Aires',
      branding: 'Marca A',
    });
    expect(Object.keys(base ?? {}).sort()).toEqual([
      'branding',
      'name',
      'slug',
      'tenantId',
      'timezone',
    ]);
    expect(await reader.findBaseBySlug('negocio-inexistente')).toBeNull();
  });

  it('serves each slug its own tenant and 404 for an unknown one', async () => {
    const a = await request(app.getHttpServer())
      .get('/api/v1/public/businesses/negocio-a')
      .expect(200);
    const b = await request(app.getHttpServer())
      .get('/api/v1/public/businesses/negocio-b')
      .expect(200);
    expect(publicBusinessProfileSchema.parse(a.body)).toEqual(a.body);
    expect(a.body).toMatchObject({ name: 'Negocio A', branding: 'Marca A' });
    expect(b.body).toMatchObject({ name: 'Negocio B', branding: null });
    expect(JSON.stringify(a.body)).not.toMatch(/currency|ARS|tenantId/);
    expect(hoursCalls).toEqual([tenantA, tenantB]);

    await request(app.getHttpServer())
      .get('/api/v1/public/businesses/negocio-inexistente')
      .expect(404);
    expect(hoursCalls).toHaveLength(2);
  });
});
