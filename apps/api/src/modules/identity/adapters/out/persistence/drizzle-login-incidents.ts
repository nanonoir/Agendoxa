import { runTransaction, type DatabaseConnection } from '@agendoxa/database';
import { sql } from 'drizzle-orm';
import { LOCK_TIMEOUT_MS } from '../../../../../platform/transactions/drizzle-transaction-runner.js';
import type {
  LoginIncidentSignal,
  LoginIncidentSink,
} from '../../../application/ports.js';
import { storeFailure } from './session-store-error.js';

/**
 * Separate best-effort persistence of the login security incident (BR-IAM-12).
 * One statement in its own bounded transaction: it never joins a session
 * write. The episode ID is the durable dedupe key. A signal whose account does
 * not exist stores nothing, so the table never holds a typed email and the
 * public answer for a known or unknown account is the same.
 */
export class DrizzleLoginIncidentStore implements LoginIncidentSink {
  constructor(
    private readonly pool: DatabaseConnection['pool'],
    private readonly timeoutMs: number = LOCK_TIMEOUT_MS,
  ) {
    if (!Number.isInteger(timeoutMs) || timeoutMs <= 0) {
      throw new Error('timeoutMs must be a positive integer');
    }
  }

  async record({ episodeId, canonicalEmail }: LoginIncidentSignal) {
    try {
      await runTransaction(this.pool, async (transaction) => {
        await transaction.execute(
          `SET LOCAL statement_timeout = '${this.timeoutMs}ms'`,
        );
        await transaction.execute(sql`
          INSERT INTO login_security_incidents (episode_id, user_id)
          SELECT ${episodeId}, id FROM users WHERE lower(email COLLATE "C") = ${canonicalEmail}
          ON CONFLICT (episode_id) DO NOTHING`);
      });
    } catch (error) {
      // Only a SQLSTATE: the driver error carries the statement and the email.
      throw storeFailure(error);
    }
  }
}

export interface VisibleLoginIncident {
  incidentId: string;
  /** The affected person's membership in the reader's tenant. */
  membershipId: string;
  occurredAt: Date;
}

/**
 * Internal projection, with no HTTP exposure. Both conditions are read at call
 * time: the reader is an active Admin of the tenant and the affected user has
 * an active membership there. It returns no user ID, email or episode ID.
 */
export class DrizzleLoginIncidentProjection {
  constructor(private readonly db: DatabaseConnection['db']) {}

  async visibleTo(
    tenantId: string,
    readerUserId: string,
    limit = 50,
  ): Promise<VisibleLoginIncident[]> {
    const { rows } = await this.db.execute<{
      incident_id: string;
      membership_id: string;
      // Raw `execute` returns the driver's text for timestamps.
      occurred_at: Date | string;
    }>(sql`
      SELECT i.id AS incident_id, m.id AS membership_id, i.occurred_at
      FROM login_security_incidents i
      JOIN tenant_memberships m
        ON m.user_id = i.user_id AND m.tenant_id = ${tenantId} AND m.status = 'ACTIVE'
      WHERE EXISTS (
        SELECT 1
        FROM tenant_memberships a
        JOIN roles r ON r.tenant_id = a.tenant_id AND r.id = a.role_id
        JOIN users u ON u.id = a.user_id
        WHERE a.tenant_id = ${tenantId} AND a.user_id = ${readerUserId}
          AND a.status = 'ACTIVE' AND u.status = 'ACTIVE'
          AND r.system_key = 'ADMIN' AND r.is_active
      )
      ORDER BY i.occurred_at DESC, i.id
      LIMIT ${Math.min(Math.max(Math.trunc(limit), 1), 200)}`);
    return rows.map((row) => ({
      incidentId: row.incident_id,
      membershipId: row.membership_id,
      occurredAt: new Date(row.occurred_at),
    }));
  }
}
