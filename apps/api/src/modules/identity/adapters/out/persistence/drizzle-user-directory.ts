import { users, type DatabaseConnection } from '@agendoxa/database';
import { eq, type SQL } from 'drizzle-orm';
import type { Account, UserDirectory } from '../../../application/ports.js';

/** Compares the key as received; the canonical rule is pending with #30. */
export class DrizzleUserDirectory implements UserDirectory {
  constructor(private readonly db: DatabaseConnection['db']) {}

  findByCanonicalEmail(canonicalEmail: string): Promise<Account | null> {
    return this.findWhere(eq(users.email, canonicalEmail));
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
      canonicalEmail: row.email,
      active: row.status === 'ACTIVE',
      credentialRef: row.credentialRef,
    };
  }
}
