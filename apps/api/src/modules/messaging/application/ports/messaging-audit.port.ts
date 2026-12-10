// Narrow transactional audit boundary for messaging (BR-AUD-01, INV-AUD-01).
// Invoked inside the initiating tenant-locked `TransactionScope` so when
// AUD-01 (#87) ships `AuditModule`, its Drizzle writer plugs in atomically
// with zero changes to messaging use cases.

import type { TransactionScope } from '../../../../platform/transactions/transaction-runner.js';

export type MessagingAuditAction =
  | 'channel_connection.created'
  | 'channel_connection.updated'
  | 'channel_connection.paused'
  | 'channel_connection.resumed'
  | 'channel_connection.retired'
  | 'channel_connection.webhook_secret_rotated'
  | 'channel_connection.controls_updated'
  | 'tenant.ai_settings_updated'
  | 'conversation.takeover'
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

/**
 * Safe structured no-op fallback while AUD-01 (#87) is not yet implemented.
 * Emits zero secrets or PII.
 */
export class NoopMessagingAuditWriter implements MessagingAuditWriter {
  record(_scope: TransactionScope, _event: MessagingAuditEvent): Promise<void> {
    return Promise.resolve();
  }
}
