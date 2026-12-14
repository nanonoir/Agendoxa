// PostgreSQL adapters of the audit contract (AUD-01). Every statement runs on
// a transaction the caller owns: no commit, no pool, no savepoint of its own.
import {
  auditEvents,
  channelConnections,
  conversations,
  instanceAuditEvents,
  roles,
  services,
  tenantMemberships,
  tenants,
  users,
  type DatabaseTransaction,
} from '@agendoxa/database';
import { and, eq } from 'drizzle-orm';
import { DependencyUnavailableError } from '../errors/dependency-unavailable.js';
import { tenantTransactionOf } from '../transactions/drizzle-transaction-runner.js';
import type { TransactionScope } from '../transactions/transaction-runner.js';
import {
  assertAuditAction,
  AuditRejectedError,
  type InstanceAuditEvent,
  type TenantAuditEvent,
  type TenantAuditTrail,
} from './audit-event.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The append did not complete. Only the SQLSTATE survives: no SQL, no values. */
export class AuditStoreError extends DependencyUnavailableError {
  override readonly name = 'AuditStoreError';

  constructor(readonly sqlState: string | null) {
    super('Audit append did not complete');
  }
}

function sqlStateOf(error: unknown): string | null {
  type Driver = { severity?: unknown; code?: unknown; cause?: unknown };
  const surface = error as Driver | null;
  for (const value of [surface, surface?.cause as Driver | undefined]) {
    if (typeof value?.severity !== 'string') continue;
    if (typeof value.code === 'string' && /^[0-9A-Z]{5}$/.test(value.code)) {
      return value.code;
    }
  }
  return null;
}

async function guarded<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (error instanceof AuditRejectedError) throw error;
    throw new AuditStoreError(sqlStateOf(error));
  }
}

function checkedId(id: string, reason: 'actor' | 'target'): string {
  if (!UUID.test(id)) throw new AuditRejectedError(reason);
  return id.toLowerCase();
}

async function found(
  rows: Promise<readonly unknown[]>,
  reason: 'actor' | 'target',
): Promise<void> {
  if ((await rows).length === 0) throw new AuditRejectedError(reason);
}

/**
 * Appends tenant `AuditEvent`s on the scope of the command that caused them.
 * The scope must protect the event's tenant, and the actor membership and the
 * target are read inside that tenant, so another tenant's record never fits.
 */
export class DrizzleTenantAuditTrail implements TenantAuditTrail {
  append(scope: TransactionScope, event: TenantAuditEvent): Promise<void> {
    return guarded(async () => {
      assertAuditAction(event.action);
      const { tenantId } = event;
      const transaction = tenantTransactionOf(scope, tenantId);
      const targetId = checkedId(event.target.id, 'target');
      const membershipId =
        event.actor.kind === 'MEMBER'
          ? checkedId(event.actor.membershipId, 'actor')
          : null;
      if (membershipId) {
        await found(
          transaction
            .select({ id: tenantMemberships.id })
            .from(tenantMemberships)
            .where(
              and(
                eq(tenantMemberships.tenantId, tenantId),
                eq(tenantMemberships.id, membershipId),
              ),
            ),
          'actor',
        );
      }
      await found(this.target(transaction, tenantId, event), 'target');
      await transaction.insert(auditEvents).values({
        tenantId,
        action: event.action,
        actorKind: event.actor.kind,
        actorMembershipId: membershipId,
        operatorId:
          event.actor.kind === 'OPERATOR'
            ? event.actor.operator.operatorId
            : null,
        targetType: event.target.type,
        targetId,
        channel: event.channel,
      });
    });
  }

  private target(
    transaction: DatabaseTransaction,
    tenantId: string,
    { target }: TenantAuditEvent,
  ): Promise<readonly unknown[]> {
    const id = target.id.toLowerCase();
    switch (target.type) {
      case 'TENANT':
        return Promise.resolve(id === tenantId.toLowerCase() ? [id] : []);
      case 'TENANT_MEMBERSHIP':
        return transaction
          .select({ id: tenantMemberships.id })
          .from(tenantMemberships)
          .where(
            and(
              eq(tenantMemberships.tenantId, tenantId),
              eq(tenantMemberships.id, id),
            ),
          );
      case 'ROLE':
        return transaction
          .select({ id: roles.id })
          .from(roles)
          .where(and(eq(roles.tenantId, tenantId), eq(roles.id, id)));
      case 'SERVICE':
        return transaction
          .select({ id: services.id })
          .from(services)
          .where(and(eq(services.tenantId, tenantId), eq(services.id, id)));
      case 'CHANNEL_CONNECTION':
        return transaction
          .select({ id: channelConnections.id })
          .from(channelConnections)
          .where(
            and(
              eq(channelConnections.tenantId, tenantId),
              eq(channelConnections.id, id),
            ),
          );
      case 'CONVERSATION':
        return transaction
          .select({ id: conversations.id })
          .from(conversations)
          .where(
            and(eq(conversations.tenantId, tenantId), eq(conversations.id, id)),
          );
      default:
        throw new AuditRejectedError('target');
    }
  }
}

/**
 * Appends the instance record of a global operator action on the transaction
 * the operator command already holds (for example the IAM-03 session writer).
 */
export class DrizzleInstanceAuditTrail {
  append(
    transaction: DatabaseTransaction,
    event: InstanceAuditEvent,
  ): Promise<void> {
    return guarded(async () => {
      assertAuditAction(event.action);
      const targetId = checkedId(event.target.id, 'target');
      const subject =
        event.target.type === 'USER'
          ? transaction
              .select({ id: users.id })
              .from(users)
              .where(eq(users.id, targetId))
          : event.target.type === 'TENANT'
            ? transaction
                .select({ id: tenants.id })
                .from(tenants)
                .where(eq(tenants.id, targetId))
            : null;
      if (!subject) throw new AuditRejectedError('target');
      await found(subject, 'target');
      await transaction.insert(instanceAuditEvents).values({
        action: event.action,
        operatorId: event.operator.operatorId,
        targetType: event.target.type,
        targetId,
      });
    });
  }
}
