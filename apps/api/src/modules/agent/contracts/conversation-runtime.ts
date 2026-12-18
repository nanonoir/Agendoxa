// Internal conversation contract (CON-03 §2 and §5). Ownership with messaging
// is not agreed, so this module does not publish the shapes through shared.

export type Uuid = string;
export type Instant = string;
export type ContractVersion = 1;

export type IntegrationFailureCode =
  | 'timeout'
  | 'unavailable'
  | 'rate_limited'
  | 'invalid_response'
  | 'unsupported'
  | 'authentication_failed';

export interface IntegrationFailure {
  code: IntegrationFailureCode;
  retryAfterMs?: number;
}

export interface CustomerContext {
  tenantId: Uuid;
  connectionId: Uuid;
  conversationId: Uuid;
  requesterId: Uuid;
  sourceMessageIds: Uuid[];
  controlRevision: string;
}

export interface ConversationBatch {
  version: ContractVersion;
  batchId: Uuid;
  context: CustomerContext;
  messageIds: Uuid[];
  deadlineAt: Instant;
}

/** Closed set from CON-03. There is no public busy or invalid outcome. */
export type RuntimeOutcome =
  | {
      kind: 'reply_prepared';
      draftId: Uuid;
      sourceMessageIds: Uuid[];
      /** At most successful catalog reads, with no new offer or dialogue change. */
      conversational?: true;
    }
  | { kind: 'handed_off'; summaryId: Uuid }
  | { kind: 'superseded' }
  | { kind: 'failed'; failure: IntegrationFailure };

export interface ConversationRuntimePort {
  runBatch(batch: ConversationBatch): Promise<RuntimeOutcome>;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const INSTANT =
  /^([0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2})(?:\.([0-9]{1,6}))?Z$/;

/** Parse the contract's UTC timestamp without normalizing invalid dates. */
export function instantMicros(value: Instant): bigint | undefined {
  const match = INSTANT.exec(value);
  const seconds = match?.[1];
  if (!seconds || match[0] !== value) return undefined;
  const milliseconds = Date.parse(`${seconds}Z`);
  if (
    !Number.isFinite(milliseconds) ||
    new Date(milliseconds).toISOString() !== `${seconds}.000Z`
  )
    return undefined;
  return BigInt(milliseconds) * 1000n + BigInt((match[2] ?? '').padEnd(6, '0'));
}

const BATCH_KEYS = [
  'version',
  'batchId',
  'context',
  'messageIds',
  'deadlineAt',
] as const;
const CONTEXT_KEYS = [
  'tenantId',
  'connectionId',
  'conversationId',
  'requesterId',
  'sourceMessageIds',
  'controlRevision',
] as const;

type FailedOutcome = Extract<RuntimeOutcome, { kind: 'failed' }>;

export type AcceptedBatch =
  | { ok: true; batch: ConversationBatch }
  | { ok: false; outcome: FailedOutcome };

function failed(code: IntegrationFailureCode): AcceptedBatch {
  return { ok: false, outcome: { kind: 'failed', failure: { code } } };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function hasExactKeys(
  value: Record<string, unknown>,
  keys: readonly string[],
): boolean {
  const actual = Object.keys(value);
  return (
    actual.length === keys.length &&
    keys.every((key) => Object.hasOwn(value, key))
  );
}

function isUuid(value: unknown): value is Uuid {
  return typeof value === 'string' && UUID.test(value);
}

function isInstant(value: unknown): value is Instant {
  return typeof value === 'string' && instantMicros(value) !== undefined;
}

function isUuidList(value: unknown): value is Uuid[] {
  return Array.isArray(value) && value.every(isUuid);
}

/** Structural gate. A mismatch is a typed failure and carries no artifact id. */
export function acceptConversationBatch(input: unknown): AcceptedBatch {
  if (!isRecord(input) || !hasExactKeys(input, BATCH_KEYS)) {
    return failed('invalid_response');
  }
  if (input.version !== 1) {
    return failed(
      typeof input.version === 'number' ? 'unsupported' : 'invalid_response',
    );
  }
  if (
    !isUuid(input.batchId) ||
    !isInstant(input.deadlineAt) ||
    !isUuidList(input.messageIds)
  ) {
    return failed('invalid_response');
  }

  const context: unknown = input.context;
  if (!isRecord(context) || !hasExactKeys(context, CONTEXT_KEYS)) {
    return failed('invalid_response');
  }
  if (
    !isUuid(context.tenantId) ||
    !isUuid(context.connectionId) ||
    !isUuid(context.conversationId) ||
    !isUuid(context.requesterId) ||
    !isUuidList(context.sourceMessageIds) ||
    typeof context.controlRevision !== 'string' ||
    context.controlRevision.length === 0
  ) {
    return failed('invalid_response');
  }

  return {
    ok: true,
    batch: {
      version: 1,
      batchId: input.batchId,
      messageIds: [...input.messageIds],
      deadlineAt: input.deadlineAt,
      context: {
        tenantId: context.tenantId,
        connectionId: context.connectionId,
        conversationId: context.conversationId,
        requesterId: context.requesterId,
        sourceMessageIds: [...context.sourceMessageIds],
        controlRevision: context.controlRevision,
      },
    },
  };
}
