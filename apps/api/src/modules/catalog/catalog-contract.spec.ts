import { readFileSync } from 'node:fs';
import { publicServiceListSchema, publicServiceSchema } from '@agendoxa/shared';

// Shared success example also served by the web mock (INT-01). Resolved from
// this file so the test does not depend on the working directory.
const sharedCatalogFixture = new URL(
  '../../../../../packages/shared/fixtures/public-service-list.success.json',
  import.meta.url,
);

const service = {
  id: '0b6f7c1e-3a4d-4e5f-8a9b-1c2d3e4f5a6b',
  name: 'Corte',
  description: null,
  durationMinutes: 30,
  price: '7500.00',
};

describe('publicServiceSchema and publicServiceListSchema (CON-02)', () => {
  it('accepts a valid service', () => {
    expect(publicServiceSchema.parse(service)).toEqual(service);
  });

  it('accepts a valid list, empty or not', () => {
    expect(publicServiceListSchema.parse({ items: [service] })).toEqual({
      items: [service],
    });
    expect(publicServiceListSchema.parse({ items: [] })).toEqual({
      items: [],
    });
  });

  it('rejects an unknown field in a service', () => {
    expect(
      publicServiceSchema.safeParse({ ...service, tenantId: service.id })
        .success,
    ).toBe(false);
    expect(
      publicServiceListSchema.safeParse({
        items: [{ ...service, isActive: true }],
      }).success,
    ).toBe(false);
  });

  it('rejects an unknown field at the list level', () => {
    expect(
      publicServiceListSchema.safeParse({ items: [service], total: 1 }).success,
    ).toBe(false);
  });

  it('accepts the shared success example served by the web mock', () => {
    const example: unknown = JSON.parse(
      readFileSync(sharedCatalogFixture, 'utf8'),
    );

    // parse() throws with the failing paths if the example drifts.
    expect(publicServiceListSchema.parse(example)).toEqual(example);
  });
});
