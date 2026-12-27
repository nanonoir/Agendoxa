// Narrow transactional audit boundary for messaging (BR-AUD-01, INV-AUD-01).
// Invoked inside the initiating tenant-locked `TransactionScope`, so the audit
// record commits or rolls back with the change it describes.

import type { TransactionScope } from '../../../../platform/transactions/transaction-runner.js';

export type MessagingAuditAction =
  | 'channel_connection.created'
  | 'channel_connection.updated'
  | 'channel_connection.paused'
  | 'channel_connection.resumed'
  | 'channel_connection.retired'
  | 'channel_connection.webhook_secret_rotated'
  | 'channel_connection.controls_updated'
  | 'channel_connection.restricted'
  | 'channel_connection.restriction_ended'
  | 'tenant.ai_settings_updated'
  | 'conversation.takeover'
  | 'conversation.native_intervention'
  | 'conversation.handback'
  | 'conversation.ambiguity_cleared'
  | 'conversation.human_escalated';

export interface MessagingAuditEvent {
  readonly tenantId: string;
  readonly action: MessagingAuditAction;
  readonly targetType: 'channel_connection' | 'conversation' | 'tenant';
  readonly targetId: string;
  readonly actorKind: 'MEMBER' | 'SYSTEM' | 'AI';
  readonly actorMembershipId?: string | null;
  readonly metadata?: Readonly<
    Record<string, string | number | boolean | null>
  >;
  readonly occurredAt: Date;
}

export interface MessagingAuditWriter {
  record(scope: TransactionScope, event: MessagingAuditEvent): Promise<void>;
}

export const MESSAGING_AUDIT_WRITER = Symbol('MESSAGING_AUDIT_WRITER');

/** Test double. The module wires `DrizzleMessagingAuditWriter`. */
export class NoopMessagingAuditWriter implements MessagingAuditWriter {
  record(_scope: TransactionScope, _event: MessagingAuditEvent): Promise<void> {
    return Promise.resolve();
  }
}
