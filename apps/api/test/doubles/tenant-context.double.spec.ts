import { describe, expect, it } from 'vitest';
import { PermissionDeniedError } from '../../src/platform/context/tenant-context.js';
import {
  FakePermissionChecker,
  memberContext,
} from './tenant-context.double.js';

describe('FakePermissionChecker', () => {
  const context = memberContext({
    tenantId: 'tenant-a',
    membershipId: 'membership-a',
  });

  it('allows a granted permission and records the check', async () => {
    const permissions = new FakePermissionChecker(['bookings.create']);

    await expect(
      permissions.require(context, 'bookings.create'),
    ).resolves.toBeUndefined();
    expect(permissions.checks).toEqual([
      {
        tenantId: 'tenant-a',
        membershipId: 'membership-a',
        permission: 'bookings.create',
        allowed: true,
      },
    ]);
  });

  it('denies a permission that was not granted', async () => {
    const permissions = new FakePermissionChecker(['schedule.view']);

    const denial = permissions.require(context, 'catalog.manage');

    await expect(denial).rejects.toBeInstanceOf(PermissionDeniedError);
    await expect(denial).rejects.toMatchObject({
      permission: 'catalog.manage',
    });
    expect(permissions.checks).toEqual([
      expect.objectContaining({ permission: 'catalog.manage', allowed: false }),
    ]);
  });
});
