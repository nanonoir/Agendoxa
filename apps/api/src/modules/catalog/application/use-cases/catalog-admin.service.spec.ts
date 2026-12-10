import type { Resource, Service } from '@agendoxa/shared';
import {
  FakePermissionChecker,
  memberContext,
} from '../../../../../test/doubles/tenant-context.double.js';
import { RecordingTransactionRunner } from '../../../../../test/doubles/transaction-runner.double.js';
import { PermissionDeniedError } from '../../../../platform/context/tenant-context.js';
import type { TransactionScope } from '../../../../platform/transactions/transaction-runner.js';
import type { CatalogAdminRepository } from '../ports/catalog-admin-repository.js';
import {
  CatalogAdminService,
  CatalogItemNotFoundError,
} from './catalog-admin.service.js';

const context = memberContext();
const service: Service = {
  id: '00000000-0000-4000-8000-000000000001',
  name: 'Corte',
  description: null,
  durationMinutes: 30,
  price: '8000.00',
  isActive: true,
};
const resource: Resource = {
  id: '00000000-0000-4000-8000-000000000002',
  name: 'Puesto 1',
  kind: 'PHYSICAL',
  preferenceOrder: null,
  isActive: true,
};
const serviceInput = {
  name: 'Corte',
  durationMinutes: 30,
  price: '8000.00',
};
const resourceInput = { name: 'Puesto 1', kind: 'PHYSICAL' } as const;
const servicePatch = { description: null, isActive: false };
const resourcePatch = { preferenceOrder: null, isActive: false };

const writes = [
  {
    method: 'updateService',
    execute: (catalog: CatalogAdminService) =>
      catalog.updateService(context, service.id, servicePatch),
    args: [service.id, servicePatch],
  },
  {
    method: 'updateResource',
    execute: (catalog: CatalogAdminService) =>
      catalog.updateResource(context, resource.id, resourcePatch),
    args: [resource.id, resourcePatch],
  },
  {
    method: 'linkServiceResource',
    execute: (catalog: CatalogAdminService) =>
      catalog.linkServiceResource(context, service.id, resource.id),
    args: [service.id, resource.id],
  },
  {
    method: 'unlinkServiceResource',
    execute: (catalog: CatalogAdminService) =>
      catalog.unlinkServiceResource(context, service.id, resource.id),
    args: [service.id, resource.id],
  },
] as const;

function setup(permissions: string[] = ['catalog.manage', 'schedule.view']) {
  const transactions = new RecordingTransactionRunner();
  function write<T>(label: string, result: T) {
    return vi.fn((scope: TransactionScope) => {
      transactions.use(scope, label);
      return Promise.resolve(result);
    });
  }
  const repository = {
    listServices: vi.fn().mockResolvedValue([service]),
    getService: vi.fn().mockResolvedValue(service),
    createService: write('createService', service),
    lockServicePrice: write<string | undefined>(
      'lockServicePrice',
      service.price,
    ),
    updateService: write<Service | undefined>('updateService', service),
    listResources: vi.fn().mockResolvedValue([resource]),
    getResource: vi.fn().mockResolvedValue(resource),
    createResource: write('createResource', resource),
    updateResource: write<Resource | undefined>('updateResource', resource),
    listServiceResources: vi.fn().mockResolvedValue([resource]),
    linkServiceResource: write('linkServiceResource', true),
    unlinkServiceResource: write('unlinkServiceResource', true),
  } satisfies CatalogAdminRepository;
  const checker = new FakePermissionChecker(permissions);
  const audit = { append: vi.fn().mockResolvedValue(undefined) };
  return {
    catalog: new CatalogAdminService(repository, checker, transactions, audit),
    audit,
    checker,
    repository,
    transactions,
  };
}

describe('CatalogAdminService', () => {
  it('passes the verified tenant and list visibility to scoped reads', async () => {
    const { catalog, checker, repository, transactions } = setup([
      'schedule.view',
    ]);
    await expect(catalog.listServices(context, true)).resolves.toEqual({
      items: [service],
    });
    await expect(catalog.listResources(context, false)).resolves.toEqual({
      items: [resource],
    });
    await expect(catalog.getService(context, service.id)).resolves.toBe(
      service,
    );
    await expect(catalog.getResource(context, resource.id)).resolves.toBe(
      resource,
    );
    await expect(
      catalog.listServiceResources(context, service.id),
    ).resolves.toEqual({
      items: [resource],
    });
    expect(repository.listServices).toHaveBeenCalledWith(
      context.tenantId,
      true,
    );
    expect(repository.listResources).toHaveBeenCalledWith(
      context.tenantId,
      false,
    );
    expect(repository.getService).toHaveBeenCalledWith(
      context.tenantId,
      service.id,
    );
    expect(repository.getResource).toHaveBeenCalledWith(
      context.tenantId,
      resource.id,
    );
    expect(repository.listServiceResources).toHaveBeenCalledWith(
      context.tenantId,
      service.id,
    );
    expect(checker.checks.map(({ permission }) => permission)).toEqual(
      Array(5).fill('schedule.view'),
    );
    expect(transactions.events).toEqual([]);
  });

  it('does not open a transaction when write permission is denied', async () => {
    const { catalog, checker, repository, transactions } = setup([
      'schedule.view',
    ]);
    const attempts = await Promise.allSettled(
      writes.map(({ execute }) => execute(catalog)),
    );
    expect(attempts.map(({ status }) => status)).toEqual(
      Array(writes.length).fill('rejected'),
    );
    for (const attempt of attempts) {
      if (attempt.status === 'rejected') {
        expect(attempt.reason).toBeInstanceOf(PermissionDeniedError);
      }
    }
    expect(checker.checks.map(({ permission }) => permission)).toEqual(
      Array(writes.length).fill('catalog.manage'),
    );
    expect(transactions.events).toEqual([]);
    for (const operation of Object.values(repository)) {
      expect(operation).not.toHaveBeenCalled();
    }
  });

  it.each(writes)(
    '$method writes inside the transaction for the verified tenant',
    async ({ method, execute, args }) => {
      const { catalog, repository, transactions } = setup(['catalog.manage']);
      await execute(catalog);
      const scope = transactions.events[0]?.scope;
      expect(transactions.events).toEqual([
        { type: 'lockTenant', tenantId: context.tenantId, scope },
        { type: 'use', scope, label: method },
        { type: 'commit', scope },
      ]);
      expect(repository[method]).toHaveBeenCalledExactlyOnceWith(
        scope,
        context.tenantId,
        ...args,
      );
    },
  );

  it('creates inside the transaction of its initiator without opening another', async () => {
    const { catalog, repository, transactions } = setup(['catalog.manage']);
    await transactions.runInTenant(context.tenantId, async (scope) => {
      await catalog.createServiceInScope(scope, context, serviceInput);
      await catalog.createResourceInScope(scope, context, resourceInput);
    });
    const scope = transactions.events[0]?.scope;
    expect(transactions.events).toEqual([
      { type: 'lockTenant', tenantId: context.tenantId, scope },
      { type: 'use', scope, label: 'createService' },
      { type: 'use', scope, label: 'createResource' },
      { type: 'commit', scope },
    ]);
    expect(repository.createService).toHaveBeenCalledExactlyOnceWith(
      scope,
      context.tenantId,
      serviceInput,
    );
    expect(repository.createResource).toHaveBeenCalledExactlyOnceWith(
      scope,
      context.tenantId,
      resourceInput,
    );
  });

  it('audits only an actual price change, attributed to the acting membership', async () => {
    const { catalog, audit, repository } = setup();
    repository.updateService.mockResolvedValue({ ...service, price: '9.00' });
    await catalog.updateService(context, service.id, { price: '9.00' });
    expect(audit.append).toHaveBeenCalledExactlyOnceWith(expect.anything(), {
      tenantId: context.tenantId,
      action: 'service.price_changed',
      actor: { kind: 'MEMBER', membershipId: context.actor.membershipId },
      target: { type: 'SERVICE', id: service.id },
      channel: 'CRM',
    });

    audit.append.mockClear();
    repository.updateService.mockResolvedValue(service);
    await catalog.updateService(context, service.id, { price: service.price });
    await catalog.updateService(context, service.id, { isActive: false });
    expect(audit.append).not.toHaveBeenCalled();
  });

  it('fails the update when the price audit cannot be appended', async () => {
    const { catalog, audit, repository, transactions } = setup();
    repository.updateService.mockResolvedValue({ ...service, price: '9.00' });
    audit.append.mockRejectedValueOnce(new Error('append failed'));
    await expect(
      catalog.updateService(context, service.id, { price: '9.00' }),
    ).rejects.toThrow('append failed');
    expect(transactions.events.at(-1)?.type).toBe('rollback');
  });

  it.each(writes)(
    '$method rechecks authority inside the guarded transaction and writes nothing when it was revoked',
    async ({ execute }) => {
      const { catalog, checker, repository, transactions } = setup([
        'catalog.manage',
      ]);
      vi.spyOn(checker, 'requireInScope').mockRejectedValueOnce(
        new PermissionDeniedError('catalog.manage'),
      );
      await expect(execute(catalog)).rejects.toBeInstanceOf(
        PermissionDeniedError,
      );
      expect(transactions.events.map(({ type }) => type)).toEqual([
        'lockTenant',
        'rollback',
      ]);
      for (const operation of Object.values(repository)) {
        expect(operation).not.toHaveBeenCalled();
      }
    },
  );

  it('reports missing entities and pairs without treating an empty list as missing', async () => {
    const { catalog, repository, transactions } = setup();
    repository.getService.mockResolvedValueOnce(undefined);
    repository.updateResource.mockResolvedValueOnce(undefined);
    repository.listServiceResources
      .mockResolvedValueOnce(undefined)
      .mockResolvedValueOnce([]);
    repository.linkServiceResource.mockResolvedValueOnce(false);
    repository.unlinkServiceResource.mockResolvedValueOnce(false);

    await expect(
      catalog.getService(context, service.id),
    ).rejects.toBeInstanceOf(CatalogItemNotFoundError);
    await expect(
      catalog.updateResource(context, resource.id, { isActive: false }),
    ).rejects.toBeInstanceOf(CatalogItemNotFoundError);
    await expect(
      catalog.listServiceResources(context, service.id),
    ).rejects.toBeInstanceOf(CatalogItemNotFoundError);
    await expect(
      catalog.listServiceResources(context, service.id),
    ).resolves.toEqual({ items: [] });
    await expect(
      catalog.linkServiceResource(context, service.id, resource.id),
    ).rejects.toBeInstanceOf(CatalogItemNotFoundError);
    await expect(
      catalog.unlinkServiceResource(context, service.id, resource.id),
    ).rejects.toBeInstanceOf(CatalogItemNotFoundError);
    expect(
      transactions.events.filter(({ type }) => type === 'rollback'),
    ).toHaveLength(3);
  });
});
