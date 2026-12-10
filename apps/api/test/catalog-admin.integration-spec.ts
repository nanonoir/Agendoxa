import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  bookings,
  createDatabase,
  customers,
  type DatabaseConnection,
  serviceResources,
  slotClaims,
  tenants,
  users,
} from '@agendoxa/database';
import type {
  CreateResourceRequest,
  CreateServiceRequest,
  Resource,
  Service,
} from '@agendoxa/shared';
import {
  type INestApplication,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { and, eq } from 'drizzle-orm';
import request, { type Test as HttpTest } from 'supertest';
import type { App } from 'supertest/types.js';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { AppModule } from '../src/app.module.js';
import {
  DATABASE_CONNECTION,
  DatabaseModule,
} from '../src/database/database.module.js';
import {
  CATALOG_REQUEST_CONTEXT,
  CatalogAdminController,
  type CatalogRequestContext,
} from '../src/modules/catalog/adapters/in/http/catalog-admin.controller.js';
import { catalogAdminServiceProvider } from '../src/modules/catalog/catalog.module.js';
import { TenantsModule } from '../src/modules/tenants/index.js';
import {
  PERMISSION_CHECKER,
  type PermissionChecker,
} from '../src/platform/context/tenant-context.js';
import { configureHttp } from '../src/platform/http/configure-http.js';
import { httpIdempotencyProvider } from '../src/platform/http/idempotency/index.js';
import {
  FakePermissionChecker,
  memberContext,
} from './doubles/tenant-context.double.js';

const rootEnv = fileURLToPath(new URL('../../../.env', import.meta.url));
if (existsSync(rootEnv)) process.loadEnvFile(rootEnv);
const testUrl = process.env.DATABASE_URL_TEST;
if (!testUrl || !new URL(testUrl).pathname.endsWith('_test')) {
  throw new Error(
    'DATABASE_URL_TEST must point to a dedicated database ending in _test.',
  );
}
const databaseName = `agendoxa_cat_it_${randomUUID().replaceAll('-', '')}`;
const isolatedUrl = new URL(testUrl);
isolatedUrl.pathname = `/${databaseName}`;
const databasePackage = fileURLToPath(
  new URL('../../../packages/database', import.meta.url),
);

const tenantA = memberContext({
  tenantId: randomUUID(),
  membershipId: randomUUID(),
});
const tenantB = memberContext({
  tenantId: randomUUID(),
  membershipId: randomUUID(),
});
const viewer = memberContext({
  tenantId: tenantA.tenantId,
  membershipId: randomUUID(),
});
const insufficient = memberContext({
  tenantId: tenantA.tenantId,
  membershipId: randomUUID(),
});
const actors = new Map([
  ['manager-a', tenantA],
  ['manager-b', tenantB],
  ['viewer', viewer],
  ['insufficient', insufficient],
]);
const managerPermissions = new FakePermissionChecker([
  'schedule.view',
  'catalog.manage',
]);
const viewerPermissions = new FakePermissionChecker(['schedule.view']);
const insufficientPermissions = new FakePermissionChecker();
const permissionsByMembership = new Map([
  [tenantA.actor.membershipId, managerPermissions],
  [tenantB.actor.membershipId, managerPermissions],
  [viewer.actor.membershipId, viewerPermissions],
]);
const permissions: PermissionChecker = {
  require(context, key) {
    return (
      permissionsByMembership.get(context.actor.membershipId) ??
      insufficientPermissions
    ).require(context, key);
  },
  requireInScope(_scope, context, key) {
    return this.require(context, key);
  },
};
const auth: CatalogRequestContext = {
  resolve(req, tenantId) {
    const actor = req.header('x-test-actor');
    if (actor === 'mismatched-context') return Promise.resolve(tenantB);
    const context = actors.get(actor ?? '');
    if (!context) throw new UnauthorizedException();
    if (context.tenantId !== tenantId) throw new NotFoundException();
    return Promise.resolve(context);
  },
};

const serviceBody = {
  name: 'Corte',
  description: 'Corte clásico',
  durationMinutes: 30,
  price: '8000.50',
};
const resourceBody = { name: 'Puesto 1', kind: 'PHYSICAL', preferenceOrder: 2 };
const baseA = `/api/v1/tenants/${tenantA.tenantId}`;
const baseB = `/api/v1/tenants/${tenantB.tenantId}`;

describe('administrative catalog through NestJS and PostgreSQL', () => {
  const admin = createDatabase(testUrl);
  let created = false;
  let app: INestApplication<App>;
  let connection: DatabaseConnection;

  beforeAll(async () => {
    await admin.pool.query(`CREATE DATABASE "${databaseName}"`);
    created = true;
    const migration = spawnSync(
      process.execPath,
      ['--import', 'tsx', 'scripts/migrate.ts'],
      {
        cwd: databasePackage,
        encoding: 'utf8',
        env: { ...process.env, DATABASE_URL: isolatedUrl.toString() },
        timeout: 30_000,
      },
    );
    expect(migration.status, migration.stderr || migration.error?.message).toBe(
      0,
    );
    vi.stubEnv('DATABASE_URL', isolatedUrl.toString());
    const module = await Test.createTestingModule({
      imports: [AppModule, DatabaseModule, TenantsModule],
      controllers: [CatalogAdminController],
      providers: [
        catalogAdminServiceProvider,
        httpIdempotencyProvider,
        { provide: PERMISSION_CHECKER, useValue: permissions },
        { provide: CATALOG_REQUEST_CONTEXT, useValue: auth },
      ],
    }).compile();
    app = module.createNestApplication();
    configureHttp(app);
    await app.init();
    connection = app.get<DatabaseConnection>(DATABASE_CONNECTION);
    // Replay records reference the acting user, as real sessions provide.
    await seedUsers(tenantA, tenantB);
    await connection.db.insert(tenants).values([
      {
        id: tenantA.tenantId,
        name: 'Catalog A',
        slug: 'catalog-a',
        timezone: 'America/Argentina/Buenos_Aires',
        currency: 'ARS',
      },
      {
        id: tenantB.tenantId,
        name: 'Catalog B',
        slug: 'catalog-b',
        timezone: 'America/Argentina/Buenos_Aires',
        currency: 'ARS',
      },
    ]);
  }, 60_000);

  afterAll(async () => {
    try {
      await app?.close();
    } finally {
      vi.unstubAllEnvs();
      try {
        if (created)
          await admin.pool.query(
            `DROP DATABASE "${databaseName}" WITH (FORCE)`,
          );
      } finally {
        await admin.close();
      }
    }
  });

  const api = () => request(app.getHttpServer());

  const seedUsers = (...contexts: (typeof tenantA)[]) =>
    connection.db
      .insert(users)
      .values(
        contexts.map(({ actor }) => ({
          id: actor.userId,
          email: `${actor.userId}@example.test`,
          fullName: 'Catalog test actor',
        })),
      )
      // The context double reuses one user for every actor by default.
      .onConflictDoNothing();

  async function createService(
    overrides: Partial<CreateServiceRequest> = {},
    base = baseA,
    actor = 'manager-a',
  ): Promise<Service> {
    const response = await api()
      .post(`${base}/services`)
      .set('x-test-actor', actor)
      .set('Idempotency-Key', randomUUID())
      .send({ ...serviceBody, ...overrides })
      .expect(201);
    return response.body as Service;
  }

  async function createResource(
    overrides: Partial<CreateResourceRequest> = {},
    base = baseA,
    actor = 'manager-a',
  ): Promise<Resource> {
    const response = await api()
      .post(`${base}/resources`)
      .set('x-test-actor', actor)
      .set('Idempotency-Key', randomUUID())
      .send({ ...resourceBody, ...overrides })
      .expect(201);
    return response.body as Resource;
  }

  it('keeps the administrative routes out of the production app until the platform adapters are available', async () => {
    const module = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    const productionApp = module.createNestApplication<INestApplication<App>>();
    try {
      configureHttp(productionApp);
      await productionApp.init();
      await request(productionApp.getHttpServer())
        .get(`${baseA}/services`)
        .expect(404);
      await request(productionApp.getHttpServer())
        .post(`${baseA}/resources`)
        .send(resourceBody)
        .expect(404);
    } finally {
      await productionApp.close();
    }
  });

  async function expectTenantGuard(
    tenantId: string,
    blockedRequest: HttpTest,
    independentRequest: HttpTest,
  ) {
    const holder = await connection.pool.connect();
    let pending: Promise<void> | undefined;
    let transactionOpen = false;
    try {
      await holder.query('BEGIN');
      transactionOpen = true;
      const {
        rows: [holderBackend],
      } = await holder.query<{ pid: number }>('SELECT pg_backend_pid() AS pid');
      await holder.query(
        'SELECT id FROM tenants WHERE id = $1 FOR NO KEY UPDATE',
        [tenantId],
      );

      // Retain the result even if a regression completes the request early.
      let finished = false;
      const result = blockedRequest
        .timeout({ deadline: 8_000 })
        .then(
          () => ({ ok: true }) as const,
          (error: unknown) => ({ ok: false, error }) as const,
        )
        .finally(() => {
          finished = true;
        });
      pending = result.then(() => undefined);

      // Observe this exact blocker from another connection before testing tenant B.
      await expect
        .poll(
          async () => {
            if (finished) return false;
            const { rows } = await connection.pool.query<{ waiting: boolean }>(
              "SELECT EXISTS (SELECT 1 FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock' AND $1::int = ANY(pg_blocking_pids(pid))) AS waiting",
              [holderBackend.pid],
            );
            return rows[0].waiting;
          },
          { interval: 20, timeout: 2_000 },
        )
        .toBe(true);
      await independentRequest.timeout({ deadline: 2_000 });
      expect(
        finished,
        'tenant A must still be blocked after tenant B finishes',
      ).toBe(false);

      await holder.query('COMMIT');
      transactionOpen = false;
      const response = await result;
      if (!response.ok) throw response.error;
    } finally {
      try {
        // Release the lock even when a request or assertion fails.
        if (transactionOpen) await holder.query('ROLLBACK');
      } finally {
        holder.release();
        await pending;
      }
    }
  }

  async function createGuardTenant() {
    const tenantId = randomUUID();
    const actor = 'manager-' + tenantId;
    const context = memberContext({ tenantId, membershipId: randomUUID() });
    actors.set(actor, context);
    permissionsByMembership.set(context.actor.membershipId, managerPermissions);
    await seedUsers(context);
    await connection.db.insert(tenants).values({
      id: tenantId,
      name: 'Catalog lock test',
      slug: 'catalog-lock-' + tenantId,
      timezone: 'UTC',
      currency: 'ARS',
    });
    return { tenantId, actor, base: '/api/v1/tenants/' + tenantId };
  }

  it.each(['services', 'resources'] as const)(
    'serializes deactivation of %s in one tenant while another tenant proceeds',
    async (collection) => {
      const [firstTenant, secondTenant] = await Promise.all([
        createGuardTenant(),
        createGuardTenant(),
      ]);
      const create = collection === 'services' ? createService : createResource;
      const first = await create({}, firstTenant.base, firstTenant.actor);
      const second = await create({}, secondTenant.base, secondTenant.actor);

      await expectTenantGuard(
        firstTenant.tenantId,
        api()
          .patch(firstTenant.base + '/' + collection + '/' + first.id)
          .set('x-test-actor', firstTenant.actor)
          .send({ isActive: false })
          .expect(200)
          .expect({ ...first, isActive: false }),
        api()
          .patch(secondTenant.base + '/' + collection + '/' + second.id)
          .set('x-test-actor', secondTenant.actor)
          .send({ isActive: false })
          .expect(200)
          .expect({ ...second, isActive: false }),
      );
    },
    12_000,
  );

  it('serializes unlinking in one tenant while another tenant proceeds', async () => {
    const [firstTenant, secondTenant] = await Promise.all([
      createGuardTenant(),
      createGuardTenant(),
    ]);
    const firstService = await createService(
      {},
      firstTenant.base,
      firstTenant.actor,
    );
    const firstResource = await createResource(
      {},
      firstTenant.base,
      firstTenant.actor,
    );
    const secondService = await createService(
      {},
      secondTenant.base,
      secondTenant.actor,
    );
    const secondResource = await createResource(
      {},
      secondTenant.base,
      secondTenant.actor,
    );
    const firstList =
      firstTenant.base + '/services/' + firstService.id + '/resources';
    const secondList =
      secondTenant.base + '/services/' + secondService.id + '/resources';
    const firstLink = firstList + '/' + firstResource.id;
    const secondLink = secondList + '/' + secondResource.id;

    await api()
      .put(firstLink)
      .set('x-test-actor', firstTenant.actor)
      .expect(204);
    await api()
      .put(secondLink)
      .set('x-test-actor', secondTenant.actor)
      .expect(204);

    await expectTenantGuard(
      firstTenant.tenantId,
      api()
        .delete(firstLink)
        .set('x-test-actor', firstTenant.actor)
        .expect(204),
      api()
        .delete(secondLink)
        .set('x-test-actor', secondTenant.actor)
        .expect(204),
    );
    await api()
      .get(firstList)
      .set('x-test-actor', firstTenant.actor)
      .expect(200)
      .expect({ items: [] });
    await api()
      .get(secondList)
      .set('x-test-actor', secondTenant.actor)
      .expect(200)
      .expect({ items: [] });
  }, 12_000);

  it('creates, reads, edits and deactivates services without exposing retired services to the public', async () => {
    const created = await createService();
    const active = await createService({ name: 'Barba', description: null });
    expect(created).toEqual({
      id: expect.any(String),
      ...serviceBody,
      isActive: true,
    });
    await api()
      .get(`/api/v1/tenants/${tenantA.tenantId.toUpperCase()}/services`)
      .set('x-test-actor', 'viewer')
      .expect(200)
      .expect('Cache-Control', 'no-store')
      .expect({ items: [active, created] });
    const detail = `${baseA}/services/${created.id}`;
    await api()
      .get(detail)
      .set('x-test-actor', 'viewer')
      .expect(200)
      .expect(created);

    const patch = {
      name: 'Corte especial',
      description: null,
      durationMinutes: 45,
      price: '9999.05',
      isActive: false,
    };
    const updated = { ...created, ...patch };
    await api()
      .patch(detail)
      .set('x-test-actor', 'manager-a')
      .send(patch)
      .expect(200)
      .expect(updated);
    await api()
      .get(detail)
      .set('x-test-actor', 'viewer')
      .expect(200)
      .expect(updated);
    await api()
      .get(`${baseA}/services?includeInactive=false`)
      .set('x-test-actor', 'viewer')
      .expect(200)
      .expect({ items: [active] });
    await api()
      .get(`${baseA}/services?includeInactive=true`)
      .set('x-test-actor', 'viewer')
      .expect(200)
      .expect({ items: [active, updated] });

    const publicList = await api()
      .get('/api/v1/public/businesses/catalog-a/services')
      .expect(200);
    expect(publicList.body).toEqual({
      items: [
        {
          id: active.id,
          name: 'Barba',
          description: null,
          durationMinutes: 30,
          price: '8000.50',
        },
      ],
    });
  });

  it('creates both resource kinds and updates resource metadata and visibility', async () => {
    const physical = await createResource();
    const professional = await createResource({
      name: 'Luz',
      kind: 'PROFESSIONAL',
      preferenceOrder: 1,
    });
    const withoutOrder = await createResource({
      name: 'Cabina',
      preferenceOrder: null,
    });
    expect(physical).toEqual({
      id: expect.any(String),
      ...resourceBody,
      isActive: true,
    });
    expect(professional.kind).toBe('PROFESSIONAL');
    await api()
      .get(`${baseA}/resources`)
      .set('x-test-actor', 'viewer')
      .expect(200)
      .expect({ items: [professional, physical, withoutOrder] });

    const detail = `${baseA}/resources/${physical.id}`;
    await api()
      .get(detail)
      .set('x-test-actor', 'viewer')
      .expect(200)
      .expect(physical);
    const patch = { name: 'Sala 2', preferenceOrder: null, isActive: false };
    const updated = { ...physical, ...patch };
    await api()
      .patch(detail)
      .set('x-test-actor', 'manager-a')
      .send(patch)
      .expect(200)
      .expect(updated);
    await api()
      .get(detail)
      .set('x-test-actor', 'viewer')
      .expect(200)
      .expect(updated);
    await api()
      .get(`${baseA}/resources`)
      .set('x-test-actor', 'viewer')
      .expect(200)
      .expect({ items: [professional, withoutOrder] });
    await api()
      .get(`${baseA}/resources?includeInactive=true`)
      .set('x-test-actor', 'viewer')
      .expect(200)
      .expect({ items: [professional, withoutOrder, updated] });
  });

  it('idempotently creates and removes a same-tenant association, including duplicate concurrent requests', async () => {
    const service = await createService({ name: 'Perfilado' });
    const resource = await createResource({ name: 'Puesto 3' });
    const list = `${baseA}/services/${service.id}/resources`;
    const link = `${list}/${resource.id}`;
    await api()
      .get(list)
      .set('x-test-actor', 'viewer')
      .expect(200)
      .expect({ items: [] });
    await Promise.all([
      api().put(link).set('x-test-actor', 'manager-a').expect(204).expect(''),
      api().put(link).set('x-test-actor', 'manager-a').expect(204).expect(''),
    ]);
    await api()
      .get(list)
      .set('x-test-actor', 'viewer')
      .expect(200)
      .expect({ items: [resource] });
    const links = await connection.db
      .select()
      .from(serviceResources)
      .where(
        and(
          eq(serviceResources.tenantId, tenantA.tenantId),
          eq(serviceResources.serviceId, service.id),
        ),
      );
    expect(links).toHaveLength(1);
    await Promise.all([
      api()
        .delete(link)
        .set('x-test-actor', 'manager-a')
        .expect(204)
        .expect(''),
      api()
        .delete(link)
        .set('x-test-actor', 'manager-a')
        .expect(204)
        .expect(''),
    ]);
    await api()
      .get(list)
      .set('x-test-actor', 'viewer')
      .expect(200)
      .expect({ items: [] });
  });

  it('preserves a confirmed booking, agreed price and active claim on update, deactivation and unlink', async () => {
    const service = await createService({ name: 'Corte agendado' });
    const resource = await createResource({ name: 'Puesto agendado' });
    const servicePath = `${baseA}/services/${service.id}`;
    const resourcePath = `${baseA}/resources/${resource.id}`;
    const links = `${servicePath}/resources`;
    const link = `${links}/${resource.id}`;
    await api().put(link).set('x-test-actor', 'manager-a').expect(204);

    const [customer] = await connection.db
      .insert(customers)
      .values({ tenantId: tenantA.tenantId })
      .returning();
    const [booking] = await connection.db
      .insert(bookings)
      .values({
        tenantId: tenantA.tenantId,
        customerId: customer.id,
        serviceId: service.id,
        status: 'CONFIRMED',
        origin: 'WHATSAPP',
        agreedPrice: service.price,
        noticeSnapshot: 0,
        collectionModeSnapshot: 'ALL_BUSINESS',
      })
      .returning();
    const [claim] = await connection.db
      .insert(slotClaims)
      .values({
        tenantId: tenantA.tenantId,
        bookingId: booking.id,
        resourceId: resource.id,
        startAt: new Date('2030-01-01T10:00:00Z'),
        endAt: new Date('2030-01-01T10:30:00Z'),
      })
      .returning();

    await api()
      .patch(servicePath)
      .set('x-test-actor', 'manager-a')
      .send({ price: '12345.67', isActive: false })
      .expect(200);
    await api()
      .patch(resourcePath)
      .set('x-test-actor', 'manager-a')
      .send({ isActive: false })
      .expect(200);
    await api()
      .get(links)
      .set('x-test-actor', 'viewer')
      .expect(200)
      .expect({ items: [{ ...resource, isActive: false }] });
    await api().delete(link).set('x-test-actor', 'manager-a').expect(204);
    await api()
      .get(links)
      .set('x-test-actor', 'viewer')
      .expect(200)
      .expect({ items: [] });
    await expect(
      connection.db.select().from(bookings).where(eq(bookings.id, booking.id)),
    ).resolves.toEqual([booking]);
    await expect(
      connection.db
        .select()
        .from(slotClaims)
        .where(eq(slotClaims.id, claim.id)),
    ).resolves.toEqual([claim]);
  });

  it('scopes list, detail, patch and compatibility to the verified tenant', async () => {
    const serviceA = await createService({ name: 'Solo A' });
    const serviceB = await createService(
      { name: 'Solo B' },
      baseB,
      'manager-b',
    );
    const resourceA = await createResource({ name: 'Recurso A' });
    const resourceB = await createResource(
      { name: 'Recurso B' },
      baseB,
      'manager-b',
    );
    const foreignService = `${baseA}/services/${serviceB.id}`;
    const foreignResource = `${baseA}/resources/${resourceB.id}`;
    const foreignLink = `${baseA}/services/${serviceA.id}/resources/${resourceB.id}`;
    await api()
      .get(`${baseB}/services`)
      .set('x-test-actor', 'manager-b')
      .expect(200)
      .expect({ items: [serviceB] });
    await api()
      .get(`${baseB}/resources`)
      .set('x-test-actor', 'manager-b')
      .expect(200)
      .expect({ items: [resourceB] });
    await api()
      .get(`${baseB}/services`)
      .set('x-test-actor', 'manager-a')
      .expect(404);
    await api()
      .get(`${baseA}/services`)
      .set('x-test-actor', 'mismatched-context')
      .expect(404);
    await api()
      .get(foreignService)
      .set('x-test-actor', 'manager-a')
      .expect(404);
    await api()
      .get(foreignResource)
      .set('x-test-actor', 'manager-a')
      .expect(404);
    await api()
      .patch(foreignService)
      .set('x-test-actor', 'manager-a')
      .send({ isActive: false })
      .expect(404);
    await api()
      .patch(foreignResource)
      .set('x-test-actor', 'manager-a')
      .send({ isActive: false })
      .expect(404);
    await api()
      .get(`${foreignService}/resources`)
      .set('x-test-actor', 'manager-a')
      .expect(404);
    await api()
      .put(`${foreignService}/resources/${resourceA.id}`)
      .set('x-test-actor', 'manager-a')
      .expect(404);
    await api().put(foreignLink).set('x-test-actor', 'manager-a').expect(404);
    await api()
      .delete(foreignLink)
      .set('x-test-actor', 'manager-a')
      .expect(404);
    await api()
      .get(`${baseB}/services/${serviceB.id}`)
      .set('x-test-actor', 'manager-b')
      .expect(200)
      .expect(serviceB);
    await api()
      .get(`${baseB}/resources/${resourceB.id}`)
      .set('x-test-actor', 'manager-b')
      .expect(200)
      .expect(resourceB);
  });

  it('rejects missing authentication, missing permission and invalid input with problem details', async () => {
    await api().get(`${baseA}/services`).expect(401);
    const readDenied = await api()
      .get(`${baseA}/resources`)
      .set('x-test-actor', 'insufficient')
      .expect(403);
    expect(readDenied.body).toMatchObject({
      code: 'forbidden',
      reason: 'missing_permission',
    });
    const writeDenied = await api()
      .post(`${baseA}/services`)
      .set('x-test-actor', 'viewer')
      .set('Idempotency-Key', randomUUID())
      .send(serviceBody)
      .expect(403);
    expect(writeDenied.body).toMatchObject({
      code: 'forbidden',
      reason: 'missing_permission',
    });
    const service = await createService({ name: 'Validaciones' });
    const resource = await createResource({ name: 'Recurso validaciones' });
    await api()
      .put(`${baseA}/services/${service.id}/resources/${resource.id}`)
      .set('x-test-actor', 'viewer')
      .expect(403);
    await api()
      .get(`${baseA}/services/${service.id}/resources`)
      .set('x-test-actor', 'viewer')
      .expect(200)
      .expect({ items: [] });

    const badQueries = [
      `${baseA}/services?includeInactive=no`,
      `${baseA}/resources?includeInactive=true&includeInactive=false`,
    ];
    for (const path of badQueries) {
      const response = await api()
        .get(path)
        .set('x-test-actor', 'viewer')
        .expect(400);
      expect(response.body).toMatchObject({
        code: 'validation',
        errors: [{ path: '/includeInactive' }],
      });
    }
    const missingKey = await api()
      .post(`${baseA}/services`)
      .set('x-test-actor', 'manager-a')
      .send(serviceBody)
      .expect(400);
    expect(missingKey.body).toMatchObject({
      code: 'validation',
      errors: [{ path: '/Idempotency-Key' }],
    });
    const invalidResource = await api()
      .post(`${baseA}/resources`)
      .set('x-test-actor', 'manager-a')
      .set('Idempotency-Key', randomUUID())
      .send({ ...resourceBody, preferenceOrder: 2147483648 })
      .expect(400);
    expect(invalidResource.body).toMatchObject({
      code: 'validation',
      errors: [{ path: '/preferenceOrder' }],
    });
    const invalidService = await api()
      .post(`${baseA}/services`)
      .set('x-test-actor', 'manager-a')
      .set('Idempotency-Key', randomUUID())
      .send({ ...serviceBody, price: 8000.5 })
      .expect(400);
    expect(invalidService.body).toMatchObject({
      code: 'validation',
      errors: [{ path: '/price' }],
    });
    const invalidText = await api()
      .patch(`${baseA}/services/${service.id}`)
      .set('x-test-actor', 'manager-a')
      .send({ description: 'Corte\u0000' })
      .expect(400);
    expect(invalidText.body).toMatchObject({
      code: 'validation',
      errors: [{ path: '/description' }],
    });
    await api()
      .patch(`${baseA}/services/${service.id}`)
      .set('x-test-actor', 'manager-a')
      .send({})
      .expect(400);
    await api()
      .patch(`${baseA}/services/${service.id}`)
      .set('x-test-actor', 'manager-a')
      .send({ agreedPrice: '1.00' })
      .expect(400);
    await api()
      .patch(`${baseA}/resources/${resource.id}`)
      .set('x-test-actor', 'manager-a')
      .send({ kind: 'PROFESSIONAL' })
      .expect(400);
    await api()
      .get(`${baseA}/resources/no-es-un-uuid`)
      .set('x-test-actor', 'viewer')
      .expect(400);
    await api()
      .get('/api/v1/tenants/no-es-un-uuid/services')
      .set('x-test-actor', 'viewer')
      .expect(400);
  });
});
