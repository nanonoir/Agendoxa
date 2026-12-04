import { describe, expect, it } from 'vitest';
import { verifiedTenantContext } from './tenant-context.js';

const actor = {
  kind: 'member' as const,
  userId: 'user-a',
  membershipId: 'membership-a',
};

describe('verifiedTenantContext', () => {
  it('builds an immutable context with the tenant and the actor', () => {
    const context = verifiedTenantContext({ tenantId: 'tenant-a', actor });

    expect(context).toEqual({ tenantId: 'tenant-a', actor });
    expect(Object.isFrozen(context)).toBe(true);
    expect(Object.isFrozen(context.actor)).toBe(true);
  });

  it.each([
    { tenantId: ' ', actor },
    { tenantId: 'tenant-a', actor: { ...actor, userId: '' } },
    { tenantId: 'tenant-a', actor: { ...actor, membershipId: ' ' } },
  ])('rejects a context without tenant or actor (%j)', (input) => {
    expect(() => verifiedTenantContext(input)).toThrow();
  });
});
