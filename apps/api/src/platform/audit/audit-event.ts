// Administrative audit contract (AUD-01, CON-01 `audit` platform). Plain
// TypeScript: no Nest, HTTP or Drizzle types. Writers append inside the
// transaction of the command they describe and never commit on their own.

import type { TransactionScope } from '../transactions/transaction-runner.js';

/** Type-only brand: an `OperatorIdentity` has no value outside its factory. */
export declare const VERIFIED_OPERATOR: unique symbol;

/**
 * A named instance operator whose identity the caller already verified
 * (TEN-Q2). It carries a stable opaque ID, never a credential or a person's
 * data. Operator ingresses (IAM-01) build it; nothing else may.
 */
export interface OperatorIdentity {
  readonly operatorId: string;
  readonly [VERIFIED_OPERATOR]: true;
}

const OPERATOR_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{7,63}$/;

export function verifiedOperator(operatorId: string): OperatorIdentity {
  if (!OPERATOR_ID.test(operatorId)) {
    throw new AuditRejectedError('operator');
  }
  return Object.freeze({ operatorId }) as OperatorIdentity;
}

export type AuditChannel = 'WHATSAPP' | 'CRM' | 'SYSTEM';

/** `domain.verb`, for example `membership.role_changed`. */
export type AuditAction = string;

/** Targets a tenant event may name. An owner adds its own with its writer. */
export type TenantAuditTargetType =
  | 'TENANT'
  | 'TENANT_MEMBERSHIP'
  | 'ROLE'
  | 'SERVICE'
  | 'CHANNEL_CONNECTION'
  | 'CONVERSATION';

export type TenantAuditActor =
  | { readonly kind: 'MEMBER'; readonly membershipId: string }
  | { readonly kind: 'OPERATOR'; readonly operator: OperatorIdentity }
  /** A durable job or the agent acting without a person. */
  | { readonly kind: 'SYSTEM' };

/** The authorized command supplies structured fields only, never request data. */
export interface TenantAuditEvent {
  readonly tenantId: string;
  readonly action: AuditAction;
  readonly actor: TenantAuditActor;
  readonly target: {
    readonly type: TenantAuditTargetType;
    readonly id: string;
  };
  readonly channel?: AuditChannel;
}

/** Appends on the scope of the command being described; never commits. */
export interface TenantAuditTrail {
  append(scope: TransactionScope, event: TenantAuditEvent): Promise<void>;
}

export type InstanceAuditTargetType = 'USER' | 'TENANT';

/** A global operator action. The target is the command's own subject. */
export interface InstanceAuditEvent {
  readonly action: AuditAction;
  readonly operator: OperatorIdentity;
  readonly target: {
    readonly type: InstanceAuditTargetType;
    readonly id: string;
  };
}

/** What an operator command passes in; the writer fills the target. */
export type OperatorCommandAudit = Omit<InstanceAuditEvent, 'target'>;

export type AuditRejection = 'action' | 'actor' | 'operator' | 'target';

/**
 * The event is invalid or names something outside the event's tenant. Only a
 * code survives: no value of the event is repeated. The command must roll back.
 */
export class AuditRejectedError extends Error {
  constructor(readonly reason: AuditRejection) {
    super(`Audit event rejected: ${reason}`);
    this.name = 'AuditRejectedError';
  }
}

const ACTION = /^[a-z][a-z0-9]*(\.[a-z][a-z0-9_]*){1,3}$/;

export function assertAuditAction(action: string): void {
  if (!ACTION.test(action)) throw new AuditRejectedError('action');
}
