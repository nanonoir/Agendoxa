// Durable job envelope contracts (CON-03 INT-DM-03/04/10, ADR-0005).
// Plain TypeScript only: no Nest, Drizzle, database or pg-boss imports.

export const SCHEDULED_ACTION_VERSION = 1 as const;
export type ScheduledActionVersion = typeof SCHEDULED_ACTION_VERSION;

export const JOB_KINDS = [
  'booking.hold-expiry.v1',
  'booking.correction-expiry.v1',
  'waitlist.priority-expiry.v1',
  'waitlist.progress.v1',
  'waitlist.entry-expiry.v1',
  'waitlist.capacity-reevaluate.v1',
  'notification.dispatch.v1',
  'notification.status-recovery.v1',
  'invitation.dispatch.v1',
  'conversation.group.v1',
  'conversation.batch-ready.v1',
  'conversation.pacing-wake.v1',
  'conversation.ai-return.v1',
  'conversation.reply-dispatch.v1',
  'conversation.status-recovery.v1',
  'contact.name-lookup.v1',
  'evidence.screen.v1',
  'evidence.screening-timeout.v1',
  'customer.deletion-execute.v1',
  'asset.deletion-execute.v1',
] as const;

export type JobKind = (typeof JOB_KINDS)[number];

const JOB_KIND_SET: ReadonlySet<string> = new Set(JOB_KINDS);
const UUID_PATTERN =
  /^(?:[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}|00000000-0000-0000-0000-000000000000|ffffffff-ffff-ffff-ffff-ffffffffffff)$/i;

const ALLOWED_ACTION_KEYS: ReadonlySet<string> = new Set([
  'version',
  'tenantId',
  'kind',
  'targetId',
  'generation',
  'dueAt',
  'dedupeKey',
]);

// Strict UTC RFC 3339 timestamp (`YYYY-MM-DDTHH:mm:ss(.sss...)?Z`).
const UTC_RFC3339_PATTERN =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?Z$/;

/**
 * Reference-only durable job envelope (CON-03 INT-DM-04/10).
 * Never carries credentials, customer PII, raw media bytes, prompts, prices
 * or pre-computed business decisions.
 */
export interface ScheduledAction {
  readonly version: ScheduledActionVersion;
  readonly tenantId: string;
  readonly kind: JobKind;
  readonly targetId: string;
  readonly generation: string;
  readonly dueAt: string;
  readonly dedupeKey: string;
}

export type ScheduledActionIdentity = Pick<
  ScheduledAction,
  'tenantId' | 'kind' | 'targetId' | 'generation'
>;

export type CreateScheduledActionInput = Omit<
  ScheduledAction,
  'version' | 'dedupeKey'
> & {
  readonly dedupeKey?: string;
};

/**
 * Raised when a job payload declares a contract version this worker does not
 * understand. Workers must fail the job terminally without domain effects.
 */
export class UnsupportedJobVersionError extends Error {
  constructor(
    readonly receivedVersion: unknown,
    readonly supportedVersion: ScheduledActionVersion = SCHEDULED_ACTION_VERSION,
  ) {
    super(
      `Unsupported scheduled action version: ${String(receivedVersion)} (expected ${supportedVersion})`,
    );
    this.name = 'UnsupportedJobVersionError';
  }
}

/** Raised when a scheduled action fails structural or identity validation. */
export class InvalidScheduledActionError extends Error {
  constructor(readonly reason: string) {
    super(`Invalid scheduled action: ${reason}`);
    this.name = 'InvalidScheduledActionError';
  }
}

function assertNonEmptySegment(value: unknown, field: string): string {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new InvalidScheduledActionError(
      `${field} must be a non-empty string`,
    );
  }
  return value;
}

export function isJobKind(value: unknown): value is JobKind {
  return typeof value === 'string' && JOB_KIND_SET.has(value);
}

/** Canonical CON-02/03 UUID wire representation, without coercion. */
export function normalizeJobUuid(value: unknown, field: string): string {
  if (
    typeof value !== 'string' ||
    value.length !== 36 ||
    !UUID_PATTERN.test(value)
  ) {
    throw new InvalidScheduledActionError(`${field} must be a UUID`);
  }
  return value.toLowerCase();
}

/**
 * Builds the canonical, collision-free deduplication key from the complete
 * logical identity `(tenantId, kind, targetId, generation)` (ADR-0005,
 * CON-03 INT-DM-03/04). UUIDs are canonicalized and generation is encoded
 * without changing its value, even if it contains `:`.
 */
export function buildScheduledActionDedupeKey(
  identity: ScheduledActionIdentity,
): string {
  const tenantId = normalizeJobUuid(identity.tenantId, 'tenantId');
  if (!isJobKind(identity.kind)) {
    throw new InvalidScheduledActionError(
      `unknown kind: ${String(identity.kind)}`,
    );
  }
  const targetId = normalizeJobUuid(identity.targetId, 'targetId');
  const generation = assertNonEmptySegment(identity.generation, 'generation');

  return [
    tenantId,
    identity.kind,
    targetId,
    encodeURIComponent(generation),
  ].join(':');
}

function assertUtcInstant(value: unknown): string {
  if (typeof value !== 'string' || !UTC_RFC3339_PATTERN.test(value)) {
    throw new InvalidScheduledActionError(
      'dueAt must be a UTC RFC 3339 timestamp ending with Z',
    );
  }
  const parsedMs = Date.parse(value);
  if (!Number.isFinite(parsedMs)) {
    throw new InvalidScheduledActionError(
      'dueAt is not a valid calendar instant',
    );
  }
  // Reject calendar rollovers such as 2026-02-30T00:00:00Z.
  const [datePart] = value.split('T');
  const isoDate = new Date(parsedMs).toISOString().slice(0, 10);
  if (isoDate !== datePart) {
    throw new InvalidScheduledActionError('dueAt is not a valid calendar date');
  }
  return value;
}

/**
 * Runtime guard for inbound/queued `ScheduledAction` payloads. Rejects unknown
 * versions with `UnsupportedJobVersionError`, unexpected extra keys, invalid
 * UTC timestamps and deduplication keys that do not match the full logical
 * identity.
 */
export function validateScheduledAction(input: unknown): ScheduledAction {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) {
    throw new InvalidScheduledActionError('payload must be a plain object');
  }

  const record = input as Record<string, unknown>;

  if (record.version !== SCHEDULED_ACTION_VERSION) {
    throw new UnsupportedJobVersionError(record.version);
  }

  for (const key of Object.keys(record)) {
    if (!ALLOWED_ACTION_KEYS.has(key)) {
      throw new InvalidScheduledActionError(`unexpected field: ${key}`);
    }
  }

  const tenantId = normalizeJobUuid(record.tenantId, 'tenantId');
  if (!isJobKind(record.kind)) {
    throw new InvalidScheduledActionError(
      `unknown kind: ${String(record.kind)}`,
    );
  }
  const targetId = normalizeJobUuid(record.targetId, 'targetId');
  const generation = assertNonEmptySegment(record.generation, 'generation');
  const dueAt = assertUtcInstant(record.dueAt);
  const dedupeKey = assertNonEmptySegment(record.dedupeKey, 'dedupeKey');

  const expectedDedupeKey = buildScheduledActionDedupeKey({
    tenantId,
    kind: record.kind,
    targetId,
    generation,
  });
  if (dedupeKey !== expectedDedupeKey) {
    throw new InvalidScheduledActionError(
      'dedupeKey must match the canonical identity (tenantId, kind, targetId, generation)',
    );
  }

  return Object.freeze({
    version: SCHEDULED_ACTION_VERSION,
    tenantId,
    kind: record.kind,
    targetId,
    generation,
    dueAt,
    dedupeKey,
  });
}

/** Builds and validates a `ScheduledAction` with its canonical `dedupeKey`. */
export function createScheduledAction(
  input: CreateScheduledActionInput,
): ScheduledAction {
  const dedupeKey =
    input.dedupeKey ??
    buildScheduledActionDedupeKey({
      tenantId: input.tenantId,
      kind: input.kind,
      targetId: input.targetId,
      generation: input.generation,
    });

  return validateScheduledAction({
    version: SCHEDULED_ACTION_VERSION,
    tenantId: input.tenantId,
    kind: input.kind,
    targetId: input.targetId,
    generation: input.generation,
    dueAt: input.dueAt,
    dedupeKey,
  });
}
