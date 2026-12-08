import { readFileSync } from 'node:fs';
import {
  createResourceRequestSchema,
  createServiceRequestSchema,
  resourceListSchema,
  resourceSchema,
  serviceListSchema,
  serviceSchema,
  updateResourceRequestSchema,
  updateServiceRequestSchema,
} from '@agendoxa/shared';

const fixture: Record<string, unknown> = JSON.parse(
  readFileSync(
    new URL(
      '../../../../../packages/shared/fixtures/catalog-admin.examples.json',
      import.meta.url,
    ),
    'utf8',
  ),
);

describe('CAT-01 administrative catalog contracts', () => {
  it('accepts the shared lists, including inactive items and an empty association', () => {
    expect(serviceListSchema.parse(fixture.services)).toEqual(fixture.services);
    expect(resourceListSchema.parse(fixture.resources)).toEqual(
      fixture.resources,
    );
    expect(resourceListSchema.parse(fixture.serviceResources)).toEqual(
      fixture.serviceResources,
    );
    expect(resourceListSchema.parse({ items: [] })).toEqual({ items: [] });
  });

  it('accepts the create and update examples for both catalog entities', () => {
    expect(createServiceRequestSchema.parse(fixture.createService)).toEqual(
      fixture.createService,
    );
    expect(updateServiceRequestSchema.parse(fixture.updateService)).toEqual(
      fixture.updateService,
    );
    expect(createResourceRequestSchema.parse(fixture.createResource)).toEqual(
      fixture.createResource,
    );
    expect(updateResourceRequestSchema.parse(fixture.updateResource)).toEqual(
      fixture.updateResource,
    );
  });

  it('accepts deactivation as a patch and distinguishes clearing an optional field', () => {
    expect(updateServiceRequestSchema.parse({ isActive: false })).toEqual({
      isActive: false,
    });
    expect(
      updateResourceRequestSchema.parse({ preferenceOrder: null }),
    ).toEqual({ preferenceOrder: null });
    expect(updateServiceRequestSchema.parse({ description: null })).toEqual({
      description: null,
    });
  });

  it.each([
    { name: 'Corte', durationMinutes: 0, price: '7500.00' },
    { name: 'Corte', durationMinutes: 1441, price: '7500.00' },
    { name: 'Corte', durationMinutes: 30, price: 7500 },
    { name: 'Corte', durationMinutes: 30, price: '7500.0' },
    { name: 'Corte', durationMinutes: 30, price: '7500.00', isActive: false },
  ])('rejects invalid service input %o', (input) => {
    expect(createServiceRequestSchema.safeParse(input).success).toBe(false);
  });

  it.each([
    { name: 'Consultorio', kind: 'ROOM' },
    { name: 'Consultorio', kind: 'PHYSICAL', preferenceOrder: -1 },
    { name: 'Consultorio', kind: 'PHYSICAL', preferenceOrder: 1.5 },
    { name: 'Consultorio', kind: 'PHYSICAL', preferenceOrder: 2147483648 },
  ])('rejects invalid resource input %o', (input) => {
    expect(createResourceRequestSchema.safeParse(input).success).toBe(false);
  });

  it('rejects empty patches and fields outside the update contract', () => {
    expect(updateServiceRequestSchema.safeParse({}).success).toBe(false);
    expect(updateResourceRequestSchema.safeParse({}).success).toBe(false);
    expect(
      updateResourceRequestSchema.safeParse({ kind: 'PHYSICAL' }).success,
    ).toBe(false);
    expect(
      updateServiceRequestSchema.safeParse({ agreedPrice: '10.00' }).success,
    ).toBe(false);
  });

  it('rejects NUL characters in catalog text but accepts ordinary line breaks', () => {
    expect(
      updateServiceRequestSchema.safeParse({ name: 'Corte\u0000' }).success,
    ).toBe(false);
    expect(
      updateServiceRequestSchema.safeParse({ description: 'Corte\u0000' })
        .success,
    ).toBe(false);
    expect(
      updateResourceRequestSchema.safeParse({ name: 'Sala\u0000' }).success,
    ).toBe(false);
    expect(
      updateServiceRequestSchema.safeParse({ description: 'Línea 1\nLínea 2' })
        .success,
    ).toBe(true);
  });

  it('rejects tenant fields and keeps inactive status in the administrative response', () => {
    const { items: services } = serviceListSchema.parse(fixture.services);
    const { items: resources } = resourceListSchema.parse(fixture.resources);
    expect(services.some((item) => !item.isActive)).toBe(true);
    expect(resources.some((item) => !item.isActive)).toBe(true);
    expect(
      serviceSchema.safeParse({ ...services[0], tenantId: services[0].id })
        .success,
    ).toBe(false);
    expect(
      resourceSchema.safeParse({ ...resources[0], tenantId: resources[0].id })
        .success,
    ).toBe(false);
  });
});
