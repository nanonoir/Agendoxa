import type { Resource, Service } from '@agendoxa/shared';
import {
  FakePermissionChecker,
  memberContext,
} from '../../../../../test/doubles/tenant-context.double.js';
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

function setup(permissions: string[] = ['catalog.manage', 'schedule.view']) {
  const repository = {
    listServices: vi.fn().mockResolvedValue([service]),
    getService: vi.fn().mockResolvedValue(service),
    createService: vi.fn().mockResolvedValue(service),
    updateService: vi.fn().mockResolvedValue(service),
    listResources: vi.fn().mockResolvedValue([resource]),
    getResource: vi.fn().mockResolvedValue(resource),
    createResource: vi.fn().mockResolvedValue(resource),
    updateResource: vi.fn().mockResolvedValue(resource),
    listServiceResources: vi.fn().mockResolvedValue([resource]),
    linkServiceResource: vi.fn().mockResolvedValue(true),
    unlinkServiceResource: vi.fn().mockResolvedValue(true),
  } satisfies CatalogAdminRepository;
  const checker = new FakePermissionChecker(permissions);
  return {
    catalog: new CatalogAdminService(repository, checker),
    checker,
    repository,
  };
}

describe('CatalogAdminService', () => {
  it('passes the verified tenant and list visibility to scoped reads', async () => {
    const { catalog, checker, repository } = setup(['schedule.view']);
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
  });

  it('requires write permission before sending a catalog mutation to storage', async () => {
    const { catalog, checker, repository } = setup(['schedule.view']);
    const serviceInput = {
      name: 'Corte',
      durationMinutes: 30,
      price: '8000.00',
    };
    const resourceInput = { name: 'Puesto 1', kind: 'PHYSICAL' } as const;
    const attempts = await Promise.allSettled([
      catalog.createService(context, serviceInput),
      catalog.updateService(context, service.id, { isActive: false }),
      catalog.createResource(context, resourceInput),
      catalog.updateResource(context, resource.id, { isActive: false }),
      catalog.linkServiceResource(context, service.id, resource.id),
      catalog.unlinkServiceResource(context, service.id, resource.id),
    ]);
    expect(attempts.map(({ status }) => status)).toEqual(
      Array(6).fill('rejected'),
    );
    expect(checker.checks.map(({ permission }) => permission)).toEqual(
      Array(6).fill('catalog.manage'),
    );
    for (const operation of Object.values(repository)) {
      expect(operation).not.toHaveBeenCalled();
    }
  });

  it('applies updates and link changes to the current tenant, preserving clear and deactivate values', async () => {
    const { catalog, repository } = setup(['catalog.manage']);
    const servicePatch = { description: null, isActive: false };
    const resourcePatch = { preferenceOrder: null };
    await catalog.updateService(context, service.id, servicePatch);
    await catalog.updateResource(context, resource.id, resourcePatch);
    await catalog.linkServiceResource(context, service.id, resource.id);
    await catalog.unlinkServiceResource(context, service.id, resource.id);
    expect(repository.updateService).toHaveBeenCalledWith(
      context.tenantId,
      service.id,
      servicePatch,
    );
    expect(repository.updateResource).toHaveBeenCalledWith(
      context.tenantId,
      resource.id,
      resourcePatch,
    );
    expect(repository.linkServiceResource).toHaveBeenCalledWith(
      context.tenantId,
      service.id,
      resource.id,
    );
    expect(repository.unlinkServiceResource).toHaveBeenCalledWith(
      context.tenantId,
      service.id,
      resource.id,
    );
  });

  it('reports missing entities and pairs without treating an empty list as missing', async () => {
    const { catalog, repository } = setup();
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
  });
});
