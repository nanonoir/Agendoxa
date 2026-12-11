import {
  roles,
  tenantMemberships,
  users,
  type DatabaseConnection,
} from '@agendoxa/database';
import type { StaffMembership, StaffMembershipList } from '@agendoxa/shared';
import { and, asc, eq } from 'drizzle-orm';
import type { StaffMembershipReader } from '../../../application/staff-memberships.js';
import { storeFailure } from './session-store-error.js';

/**
 * Read-only view of a business's memberships. `displayName` is the user's full
 * name: no email, credential or other tenant's membership is selected. The role
 * is joined by tenant, so a row of another business can never match.
 */
export class DrizzleStaffMembershipReader implements StaffMembershipReader {
  constructor(private readonly connection: DatabaseConnection) {}

  async list(tenantId: string): Promise<StaffMembershipList> {
    const rows = await this.select(tenantId).catch(fail);
    return { items: rows };
  }

  async find(
    tenantId: string,
    membershipId: string,
  ): Promise<StaffMembership | null> {
    const rows = await this.select(tenantId, membershipId).catch(fail);
    return rows[0] ?? null;
  }

  private select(
    tenantId: string,
    membershipId?: string,
  ): Promise<StaffMembership[]> {
    return this.connection.db
      .select({
        id: tenantMemberships.id,
        displayName: users.fullName,
        roleId: tenantMemberships.roleId,
        status: tenantMemberships.status,
      })
      .from(tenantMemberships)
      .innerJoin(users, eq(users.id, tenantMemberships.userId))
      .innerJoin(
        roles,
        and(
          eq(roles.tenantId, tenantMemberships.tenantId),
          eq(roles.id, tenantMemberships.roleId),
        ),
      )
      .where(
        and(
          eq(tenantMemberships.tenantId, tenantId),
          membershipId === undefined
            ? undefined
            : eq(tenantMemberships.id, membershipId),
        ),
      )
      .orderBy(asc(users.fullName), asc(tenantMemberships.id));
  }
}

function fail(error: unknown): never {
  throw storeFailure(error);
}
