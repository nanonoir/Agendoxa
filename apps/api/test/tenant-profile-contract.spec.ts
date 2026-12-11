import { readFileSync } from 'node:fs';
import {
  tenantProfileSchema,
  updateTenantProfileRequestSchema,
} from '@agendoxa/shared';

// IAM-05 (#84): the shared fixture keeps matching the exported schemas and the
// OpenAPI `TenantProfile` / `UpdateTenantProfileRequest` wire.
const data = JSON.parse(
  readFileSync(
    new URL(
      '../../../packages/shared/fixtures/tenant-profile.json',
      import.meta.url,
    ),
    'utf8',
  ),
) as {
  profile: Record<string, unknown>;
  profileWithoutBranding: Record<string, unknown>;
  updateName: unknown;
  updateBranding: unknown;
  clearBranding: unknown;
  updateBoth: unknown;
  invalidUpdates: Record<string, unknown>;
};

describe('IAM-05 tenant profile contracts', () => {
  it('validates the profile fixtures and stays strict', () => {
    for (const profile of [data.profile, data.profileWithoutBranding]) {
      expect(tenantProfileSchema.parse(profile)).toEqual(profile);
    }
    expect(
      tenantProfileSchema.safeParse({ ...data.profile, collectionMode: 'x' })
        .success,
    ).toBe(false);
    expect(
      tenantProfileSchema.safeParse({ ...data.profile, currency: 'ars' })
        .success,
    ).toBe(false);
  });

  it('accepts name and branding changes only', () => {
    for (const body of [
      data.updateName,
      data.updateBranding,
      data.clearBranding,
      data.updateBoth,
    ]) {
      expect(updateTenantProfileRequestSchema.parse(body)).toEqual(body);
    }
    expect(
      updateTenantProfileRequestSchema.parse({ name: '  Aurora  ' }),
    ).toEqual({ name: 'Aurora' });
  });

  it('rejects empty, unknown, over-long and non-editable fields', () => {
    for (const [key, body] of Object.entries(data.invalidUpdates)) {
      expect(
        updateTenantProfileRequestSchema.safeParse(body).success,
        key,
      ).toBe(false);
    }
    expect(
      updateTenantProfileRequestSchema.safeParse({ name: 'x'.repeat(121) })
        .success,
    ).toBe(false);
    expect(
      updateTenantProfileRequestSchema.parse({ name: 'x'.repeat(120) }),
    ).toEqual({ name: 'x'.repeat(120) });
    expect(
      updateTenantProfileRequestSchema.safeParse({
        branding: 'x'.repeat(2001),
      }).success,
    ).toBe(false);
    expect(
      updateTenantProfileRequestSchema.safeParse({ name: 'a\u0000b' }).success,
    ).toBe(false);
  });
});
