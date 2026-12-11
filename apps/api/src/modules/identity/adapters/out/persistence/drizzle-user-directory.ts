import { users, type DatabaseConnection } from '@agendoxa/database';
import { canonicalizeEmail } from '@agendoxa/shared';
import { eq, sql, type SQL } from 'drizzle-orm';
import type { Account, UserDirectory } from '../../../application/ports.js';

/**
 * The key is the shared canonical form. `lower(email COLLATE "C")` matches the unique
 * index, so a legacy mixed-case row is found by the same indexed lookup.
 */
export class DrizzleUserDirectory implements UserDirectory {
  constructor(private readonly db: DatabaseConnection['db']) {}

  findByCanonicalEmail(canonicalEmail: string): Promise<Account | null> {
    return this.findWhere(
      sql`lower(${users.email} COLLATE "C") = ${canonicalEmail}`,
    );
  }

  findById(userId: string): Promise<Account | null> {
    return this.findWhere(eq(users.id, userId));
  }

  private async findWhere(condition: SQL): Promise<Account | null> {
    const [row] = await this.db
      .select({
        userId: users.id,
        email: users.email,
        status: users.status,
        credentialRef: users.credentialRef,
      })
      .from(users)
      .where(condition);
    if (!row) return null;
    return {
      userId: row.userId,
      canonicalEmail: canonicalizeEmail(row.email),
      active: row.status === 'ACTIVE',
      credentialRef: row.credentialRef,
    };
  }
}
