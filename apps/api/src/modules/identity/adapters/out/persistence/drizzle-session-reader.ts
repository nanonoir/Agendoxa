import { userSessions, type DatabaseConnection } from '@agendoxa/database';
import { eq } from 'drizzle-orm';
import type {
  SessionLifecycleStore,
  StoredSession,
} from '../../../application/ports.js';

/** Returns rows as stored: the lifecycle decides expiry and revocation. */
export class DrizzleSessionReader implements Pick<
  SessionLifecycleStore,
  'findByDigest'
> {
  constructor(private readonly db: DatabaseConnection['db']) {}

  async findByDigest(tokenDigest: string): Promise<StoredSession | null> {
    const [row] = await this.db
      .select({
        tokenDigest: userSessions.tokenDigest,
        csrfToken: userSessions.csrfToken,
        userId: userSessions.userId,
        issuedAt: userSessions.issuedAt,
        expiresAt: userSessions.expiresAt,
        revokedAt: userSessions.revokedAt,
      })
      .from(userSessions)
      .where(eq(userSessions.tokenDigest, tokenDigest));
    return row ?? null;
  }
}
