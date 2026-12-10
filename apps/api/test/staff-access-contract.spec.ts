import { readFileSync } from 'node:fs';
import {
  createStaffRoleRequestSchema,
  problemSchema,
  replaceStaffRolePermissionsRequestSchema,
  STAFF_ACCESS_CONFLICT_REASONS,
  STAFF_ACCESS_FORBIDDEN_REASONS,
  staffMembershipListSchema,
  staffMembershipSchema,
  staffPermissionListSchema,
  staffRoleListSchema,
  staffRoleSchema,
  updateStaffMembershipRequestSchema,
  updateStaffRoleRequestSchema,
} from '@agendoxa/shared';

const read = (relative: string) =>
  readFileSync(new URL(relative, import.meta.url), 'utf8');
const data = JSON.parse(
  read('../../../packages/shared/fixtures/staff-access.json'),
) as Record<string, unknown>;
const openapi = read('../../../docs/design-docs/api-contracts.openapi.yaml');

describe('IAM-04 staff access contracts', () => {
  it('validates the published fixtures with the exported schemas', () => {
    const cases = {
      permissions: staffPermissionListSchema,
      role: staffRoleSchema,
      adminRole: staffRoleSchema,
      roles: staffRoleListSchema,
      membership: staffMembershipSchema,
      deactivatedMembership: staffMembershipSchema,
      memberships: staffMembershipListSchema,
      createRole: createStaffRoleRequestSchema,
      updateRole: updateStaffRoleRequestSchema,
      replacePermissions: replaceStaffRolePermissionsRequestSchema,
      reassignMembership: updateStaffMembershipRequestSchema,
      deactivateMembership: updateStaffMembershipRequestSchema,
    };
    for (const [key, schema] of Object.entries(cases)) {
      expect(schema.parse(data[key]), key).toEqual(data[key]);
    }
    for (const [key, problem] of Object.entries(
      data.problems as Record<string, unknown>,
    )) {
      expect(problemSchema.parse(problem), key).toEqual(problem);
    }
  });

  it('keeps the stable problem reasons of the CFG-05 mock', () => {
    expect(STAFF_ACCESS_FORBIDDEN_REASONS).toEqual({ adminOnly: 'admin_only' });
    expect(STAFF_ACCESS_CONFLICT_REASONS).toEqual({
      protectedRole: 'protected_role',
      roleNameTaken: 'role_name_taken',
      membershipInactive: 'membership_inactive',
      lastActiveAdmin: 'last_active_admin',
    });
    const reasons = Object.values(
      data.problems as Record<string, { reason?: string }>,
    )
      .map(({ reason }) => reason)
      .filter(Boolean);
    expect(new Set(reasons)).toEqual(
      new Set(['admin_only', ...Object.values(STAFF_ACCESS_CONFLICT_REASONS)]),
    );
  });

  it('trims names and refuses blank, long or extra fields', () => {
    expect(createStaffRoleRequestSchema.parse({ name: '  Caja ' })).toEqual({
      name: 'Caja',
    });
    for (const body of [
      { name: '   ' },
      { name: 'x'.repeat(121) },
      { name: 'Caja', systemKey: 'ADMIN' },
      {},
    ]) {
      expect(createStaffRoleRequestSchema.safeParse(body).success).toBe(false);
      expect(updateStaffRoleRequestSchema.safeParse(body).success).toBe(false);
    }
  });

  it('accepts exactly one membership change and refuses reactivation', () => {
    const roleId = '00000000-0000-4000-8000-000000001073';
    expect(
      updateStaffMembershipRequestSchema.safeParse({ roleId }).success,
    ).toBe(true);
    for (const body of [
      { roleId, status: 'DEACTIVATED' },
      { status: 'ACTIVE' },
      { roleId: 'not-a-uuid' },
      {},
    ]) {
      expect(updateStaffMembershipRequestSchema.safeParse(body).success).toBe(
        false,
      );
    }
  });

  it('refuses repeated or empty permission keys', () => {
    for (const permissions of [['a', 'a'], [''], 'a']) {
      expect(
        replaceStaffRolePermissionsRequestSchema.safeParse({ permissions })
          .success,
      ).toBe(false);
    }
    expect(
      replaceStaffRolePermissionsRequestSchema.safeParse({ permissions: [] })
        .success,
    ).toBe(true);
  });

  it('publishes the seven operations, with no membership creation or invitation', () => {
    for (const operation of [
      'listPermissions',
      'listRoles',
      'createRole',
      'renameRole',
      'replaceRolePermissions',
      'listMemberships',
      'updateMembership',
      'getTenantContext',
    ]) {
      expect(openapi, operation).toContain(`operationId: ${operation}`);
    }
    const start = openapi.indexOf('  /tenants/{tenantId}/memberships:');
    const end = openapi.indexOf('  /tenants/{tenantId}:', start);
    const memberships = openapi.slice(start, end);
    expect(memberships).not.toMatch(/^ {4}(post|put|delete):/m);
    expect(memberships).toContain('operationId: listMemberships');
    for (const reason of Object.values(STAFF_ACCESS_CONFLICT_REASONS)) {
      expect(openapi).toContain(reason);
    }
    expect(openapi).toContain('admin_only');
  });
});
