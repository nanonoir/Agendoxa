import {
  roles,
  tenantMemberships,
  users,
  type DatabaseTransaction,
} from '@agendoxa/database';
import { and, eq, ne } from 'drizzle-orm';

/**
 * An Admin counts only through an ACTIVE membership of the protected ADMIN
 * system role (never its display name) held by an ACTIVE user. The SQL trigger
 * `tenant_last_active_admin` does not look at the user, so every writer that
 * removes an Admin first calls this under the tenant guard.
 */
export async function otherEligibleAdminExists(
  transaction: DatabaseTransaction,
  tenantId: string,
  excludingMembershipId: string,
): Promise<boolean> {
  const rows = await transaction
    .select({ id: tenantMemberships.id })
    .from(tenantMemberships)
    .innerJoin(
      roles,
      and(
        eq(roles.tenantId, tenantMemberships.tenantId),
        eq(roles.id, tenantMemberships.roleId),
      ),
    )
    .innerJoin(users, eq(users.id, tenantMemberships.userId))
    .where(
      and(
        eq(tenantMemberships.tenantId, tenantId),
        eq(tenantMemberships.status, 'ACTIVE'),
        eq(roles.systemKey, 'ADMIN'),
        eq(users.status, 'ACTIVE'),
        ne(tenantMemberships.id, excludingMembershipId),
      ),
    )
    .limit(1);
  return rows.length > 0;
}
