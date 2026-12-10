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
  const tenantC = randomUUID();
  const calendarA = randomUUID();
  const calendarB = randomUUID();
  const resourceCalendarA = randomUUID();
  const resourceA = randomUUID();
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

    await observer.pool.query(
      "INSERT INTO tenants (id, name, slug, timezone, currency) VALUES ($1, 'Negocio C', 'negocio-c', 'UTC', 'ARS')",
      [tenantC],
    );
    // REAL SQL rows read by the Catalog projection. Weekday 0 is Sunday.
    const calendars: [string, string, string, string | null][] = [
      [tenantA, calendarA, 'TENANT', null],
      [tenantB, calendarB, 'TENANT', null],
      [tenantA, resourceCalendarA, 'RESOURCE', resourceA],
    ];
    await observer.pool.query(
      "INSERT INTO resources (id, tenant_id, name, kind) VALUES ($1, $2, 'Recurso privado', 'PHYSICAL')",
      [resourceA, tenantA],
    );
    for (const [tenant, id, scope, resource] of calendars) {
      await observer.pool.query(
        'INSERT INTO availability_calendars (id, tenant_id, scope, resource_id) VALUES ($1, $2, $3, $4)',
        [id, tenant, scope, resource],
      );
    }
    for (const [tenant, calendar, weekday, start, end] of [
      [tenantA, calendarA, 1, '16:00', '24:00'],
      [tenantA, calendarA, 1, '09:00', '13:00'],
      [tenantA, calendarA, 0, '10:00', '14:00'],
      [tenantA, resourceCalendarA, 2, '00:00', '23:00'],
      [tenantB, calendarB, 5, '08:30', '12:00'],
    ]) {
      await observer.pool.query(
        'INSERT INTO availability_rules (tenant_id, calendar_id, weekday, start_time, end_time) VALUES ($1, $2, $3, $4, $5)',
        [tenant, calendar, weekday, start, end],
      );
    }

    vi.stubEnv('DATABASE_URL', isolatedUrl.toString());
    // Regular hours use the REAL Catalog projection (default). Only the
    // WhatsApp source is SYNTHETIC (MSG-04 has no operational reader yet).
    const module = await Test.createTestingModule({
      imports: [
        PublicBusinessProfileModule.register({
          providers: [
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

    await request(app.getHttpServer())
      .get('/api/v1/public/businesses/negocio-inexistente')
      .expect(404);
  });

  it('serves real tenant base hours: canonical 24:00, isolated, no leaks', async () => {
    const a = await request(app.getHttpServer())
      .get('/api/v1/public/businesses/negocio-a')
      .expect(200);
    const b = await request(app.getHttpServer())
      .get('/api/v1/public/businesses/negocio-b')
      .expect(200);
    const c = await request(app.getHttpServer())
      .get('/api/v1/public/businesses/negocio-c')
      .expect(200);
    expect(a.body.regularHours).toEqual([
      { weekday: 'SUNDAY', startTime: '10:00', endTime: '14:00' },
      { weekday: 'MONDAY', startTime: '09:00', endTime: '13:00' },
      { weekday: 'MONDAY', startTime: '16:00', endTime: '24:00' },
    ]);
    expect(b.body.regularHours).toEqual([
      { weekday: 'FRIDAY', startTime: '08:30', endTime: '12:00' },
    ]);
    expect(c.body.regularHours).toEqual([]);
    const text = JSON.stringify(a.body);
    expect(text).not.toMatch(
      new RegExp(
        `${resourceA}|${calendarA}|${resourceCalendarA}|Recurso privado|TUESDAY|:00:00`,
      ),
    );
  });
});
