import {
  roles,
  tenantMemberships,
  users,
  type DatabaseConnection,
} from '@agendoxa/database';
import type { SessionView } from '@agendoxa/shared';
import { and, asc, eq } from 'drizzle-orm';
import type { TenantDirectory } from '../../../../tenants/contracts/tenant-directory.js';
import type { SessionViewReader } from '../../../application/ports.js';

/**
 * Builds the view field by field from the tables `identity` owns. Business
 * names come from `tenants`, whose table is not joined here (MOD-DM-02).
 */
export class DrizzleSessionViewReader implements SessionViewReader {
  constructor(
    private readonly db: DatabaseConnection['db'],
    private readonly tenants: TenantDirectory,
  ) {}

  async findActive(
    userId: string,
  ): Promise<Omit<SessionView, 'csrfToken'> | null> {
    const [user] = await this.db
      .select({ id: users.id, email: users.email, fullName: users.fullName })
      .from(users)
      .where(and(eq(users.id, userId), eq(users.status, 'ACTIVE')));
    if (!user) return null;
    return {
      user: { id: user.id, email: user.email, fullName: user.fullName },
      memberships: await this.activeMemberships(userId),
    };
  }

  private async activeMemberships(
    userId: string,
  ): Promise<SessionView['memberships']> {
    const rows = await this.db
      .select({
        membershipId: tenantMemberships.id,
        tenantId: tenantMemberships.tenantId,
        roleName: roles.name,
      })
      .from(tenantMemberships)
      .innerJoin(
        roles,
        and(
          eq(roles.tenantId, tenantMemberships.tenantId),
          eq(roles.id, tenantMemberships.roleId),
        ),
      )
      .where(
        and(
          eq(tenantMemberships.userId, userId),
          eq(tenantMemberships.status, 'ACTIVE'),
        ),
      )
      .orderBy(asc(tenantMemberships.createdAt), asc(tenantMemberships.id));
    const names = new Map(
      (await this.tenants.findNames(rows.map((row) => row.tenantId))).map(
        (tenant) => [tenant.tenantId, tenant],
      ),
    );
    return rows.map((row) => {
      const tenant = names.get(row.tenantId);
      // The foreign key makes this unreachable; never drop a membership.
      if (!tenant) throw new Error('Membership business could not be read');
      return {
        membershipId: row.membershipId,
        tenantId: row.tenantId,
        tenantName: tenant.name,
        tenantSlug: tenant.slug,
        roleName: row.roleName,
      };
    });
  }
}
