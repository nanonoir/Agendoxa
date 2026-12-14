// Messaging audit on the tenant `AuditEvent` table (AUD-01, BR-AUD-01).
// The table keeps structured fields only, so `metadata` is not persisted: what
// must stay verifiable (AI switched on or off, phone intervention) is part of
// the action name.

import {
  DrizzleTenantAuditTrail,
  type TenantAuditTargetType,
  type TenantAuditTrail,
} from '../../../../../platform/audit/index.js';
import type { TransactionScope } from '../../../../../platform/transactions/transaction-runner.js';
import type {
  MessagingAuditEvent,
  MessagingAuditWriter,
} from '../../../application/ports/messaging-audit.port.js';

const TARGETS: Record<
  MessagingAuditEvent['targetType'],
  TenantAuditTargetType
> = {
  channel_connection: 'CHANNEL_CONNECTION',
  conversation: 'CONVERSATION',
  tenant: 'TENANT',
};

function auditAction({ action, metadata }: MessagingAuditEvent): string {
  if (action === 'tenant.ai_settings_updated') {
    return metadata?.enabled ? 'tenant.ai_enabled' : 'tenant.ai_disabled';
  }
  // `channel_connection.*` breaks the table's `domain.verb` format.
  return action.replace('channel_connection.', 'messaging.connection_');
}

export class DrizzleMessagingAuditWriter implements MessagingAuditWriter {
  constructor(
    private readonly trail: TenantAuditTrail = new DrizzleTenantAuditTrail(),
  ) {}

  record(scope: TransactionScope, event: MessagingAuditEvent): Promise<void> {
    const membershipId =
      event.actorKind === 'MEMBER' ? event.actorMembershipId : null;
    const fromWhatsApp =
      event.actorKind === 'AI' ||
      event.action === 'conversation.native_intervention';
    return this.trail.append(scope, {
      tenantId: event.tenantId,
      action: auditAction(event),
      actor: membershipId
        ? { kind: 'MEMBER', membershipId }
        : { kind: 'SYSTEM' },
      target: { type: TARGETS[event.targetType], id: event.targetId },
      channel: membershipId ? 'CRM' : fromWhatsApp ? 'WHATSAPP' : 'SYSTEM',
    });
  }
}
