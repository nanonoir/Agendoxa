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
import { AppModule } from '../src/app.module.js';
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
  const sofia = randomUUID();
  const martin = randomUUID();
  const retiredResource = randomUUID();
  let created = false;
  let app: INestApplication<App>;

  async function connection(
    tenantId: string,
    phoneNumber: string,
    options: {
      createdAt?: string;
      lifecycle?: 'ACTIVE' | 'PAUSED' | 'RETIRED';
      status?: string;
      isPublic?: boolean;
      resources?: string[];
    },
  ): Promise<void> {
    const id = randomUUID();
    const lifecycle = options.lifecycle ?? 'ACTIVE';
    await observer.pool.query(
      `INSERT INTO channel_connections (id, tenant_id, label, provider_instance_key, phone_number, scope_kind, lifecycle, connection_status, is_public, webhook_credential_ref, paused_at, retired_at, created_at)
       VALUES ($1, $2, 'Etiqueta privada', $3, $4, $5, $6, $7, $8, 'ref-privada', $9, $10, $11)`,
      [
        id,
        tenantId,
        `instancia-${id}`,
        phoneNumber,
        options.resources ? 'RESOURCES' : 'GENERAL',
        lifecycle,
        options.status ?? 'CONNECTED',
        options.isPublic ?? true,
        lifecycle === 'PAUSED' ? new Date() : null,
        lifecycle === 'RETIRED' ? new Date() : null,
        options.createdAt ?? '2026-01-03',
      ],
    );
    for (const resourceId of options.resources ?? []) {
      await observer.pool.query(
        'INSERT INTO channel_connection_resources (tenant_id, connection_id, resource_id) VALUES ($1, $2, $3)',
        [tenantId, id, resourceId],
      );
    }
  }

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

    // WhatsApp connections as MSG-04 persists them. Only the first two of
    // tenant A and the one of tenant B are publicly operational.
    await observer.pool.query(
      "INSERT INTO resources (id, tenant_id, name, kind, is_active) VALUES ($1, $3, 'Sofía', 'PROFESSIONAL', true), ($2, $3, 'Martín', 'PROFESSIONAL', true), ($4, $3, 'Inactivo', 'PROFESSIONAL', false)",
      [sofia, martin, tenantA, retiredResource],
    );
    await connection(tenantA, '+5493794000002', {
      createdAt: '2026-01-02',
      resources: [sofia, martin, retiredResource],
    });
    await connection(tenantA, '+5493794000001', { createdAt: '2026-01-01' });
    await connection(tenantA, '+5493794000003', { lifecycle: 'PAUSED' });
    await connection(tenantA, '+5493794000004', { lifecycle: 'RETIRED' });
    await connection(tenantA, '+5493794000005', { status: 'DISCONNECTED' });
    await connection(tenantA, '+5493794000006', { status: 'AWAITING_QR' });
    await connection(tenantA, '+5493794000007', { status: 'FAILED' });
    await connection(tenantA, '+5493794000008', { isPublic: false });
    await connection(tenantA, '+5493794000009', {
      resources: [retiredResource],
    });
    await connection(tenantB, '+5493794000010', {});

    // The default application with its real readers: no WAHA, no jobs.
    vi.stubEnv('DATABASE_URL', isolatedUrl.toString());
    vi.stubEnv('JOBS_ENABLED', 'false');
    vi.stubEnv('WAHA_BASE_URL', '');
    vi.stubEnv('WAHA_API_KEY', '');
    const module = await Test.createTestingModule({
      imports: [AppModule],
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

  it('lists only the publicly operational connections of each tenant', async () => {
    const [a, b, c] = await Promise.all(
      ['negocio-a', 'negocio-b', 'negocio-c'].map((slug) =>
        request(app.getHttpServer())
          .get(`/api/v1/public/businesses/${slug}`)
          .expect(200)
          .expect('Cache-Control', 'public, max-age=300'),
      ),
    );
    // Connection order is creation order; resources are ordered by name.
    expect(a.body.whatsappLinks).toEqual([
      {
        url: 'https://wa.me/5493794000001',
        scope: 'GENERAL',
        resources: [],
      },
      {
        url: 'https://wa.me/5493794000002',
        scope: 'RESOURCE',
        resources: [
          { id: martin, name: 'Martín' },
          { id: sofia, name: 'Sofía' },
        ],
      },
    ]);
    expect(b.body.whatsappLinks).toEqual([
      {
        url: 'https://wa.me/5493794000010',
        scope: 'GENERAL',
        resources: [],
      },
    ]);
    expect(c.body.whatsappLinks).toEqual([]);
    expect(JSON.stringify(a.body)).not.toMatch(
      /Etiqueta privada|ref-privada|instancia-|Inactivo|connectionId/,
    );

    // The MSG-04 route stays and agrees with the composed profile.
    const links = await request(app.getHttpServer())
      .get('/api/v1/public/businesses/negocio-a/whatsapp-links')
      .expect(200);
    expect(links.body).toEqual({ items: a.body.whatsappLinks });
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
