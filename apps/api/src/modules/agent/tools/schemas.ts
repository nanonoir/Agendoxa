import { z } from 'zod';
import { instantMicros } from '../contracts/conversation-runtime.js';
import type {
  EnabledToolName,
  OperationContext,
  ToolInputs,
  ToolProposal,
} from './contracts.js';

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const LOCAL_DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;

export const uuidSchema = z
  .string()
  .regex(UUID_PATTERN, { error: 'Expected valid UUID' });

export const instantSchema = z
  .string()
  .refine((value) => instantMicros(value) !== undefined, {
    error: 'Expected valid UTC RFC 3339 instant',
  });

export const localDateSchema = z.string().refine(
  (value) => {
    const match = LOCAL_DATE_PATTERN.exec(value);
    if (!match) return false;
    const year = Number(match[1]);
    const month = Number(match[2]);
    const day = Number(match[3]);
    if (month < 1 || month > 12 || day < 1 || day > 31) return false;
    const parsed = new Date(Date.UTC(year, month - 1, day));
    return (
      parsed.getUTCFullYear() === year &&
      parsed.getUTCMonth() === month - 1 &&
      parsed.getUTCDate() === day
    );
  },
  { error: 'Expected valid YYYY-MM-DD local date' },
);

const emptyArgsSchema = z.strictObject({});

export const resourceSelectionSchema = z.discriminatedUnion('mode', [
  z.strictObject({ mode: z.literal('ANY') }),
  z.strictObject({ mode: z.literal('SPECIFIC'), resourceId: uuidSchema }),
]);

export const slotSelectionSchema = z.strictObject({
  serviceId: uuidSchema,
  resource: resourceSelectionSchema,
  startAt: instantSchema,
});

const findFreeSlotsArgsSchema = z
  .strictObject({
    serviceId: uuidSchema,
    resource: resourceSelectionSchema,
    from: localDateSchema,
    to: localDateSchema,
  })
  .refine((value) => value.from <= value.to, {
    error: 'Date range start must not exceed end',
    path: ['to'],
  });

export const customerActionSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('CONFIRM_HOLD'), bookingId: uuidSchema }),
  z.strictObject({ kind: z.literal('CANCEL'), bookingId: uuidSchema }),
  z.strictObject({
    kind: z.literal('RESCHEDULE'),
    bookingId: uuidSchema,
    slot: slotSelectionSchema,
  }),
]);

const prepareCustomerActionArgsSchema = z.strictObject({
  action: customerActionSchema,
});

const createHoldArgsSchema = z.strictObject({
  slot: slotSelectionSchema,
  attendeeName: z.string().trim().min(1).max(120).optional(),
});

const confirmHoldWithoutDepositArgsSchema = z.strictObject({
  bookingId: uuidSchema,
  confirmationId: uuidSchema,
});

const cancelOwnBookingArgsSchema = z.strictObject({
  bookingId: uuidSchema,
  confirmationId: uuidSchema,
  lateAcceptanceId: uuidSchema.optional(),
});

const rescheduleOwnBookingArgsSchema = z.strictObject({
  bookingId: uuidSchema,
  slot: slotSelectionSchema,
  confirmationId: uuidSchema,
  lateAcceptanceId: uuidSchema.optional(),
});

export const ENABLED_TOOL_NAMES = [
  'getBusinessInformation',
  'listServices',
  'findFreeSlots',
  'listOwnBookings',
  'prepareCustomerAction',
  'createHold',
  'confirmHoldWithoutDeposit',
  'cancelOwnBooking',
  'rescheduleOwnBooking',
] as const satisfies readonly EnabledToolName[];

const ENABLED_TOOL_SET = new Set<string>(ENABLED_TOOL_NAMES);

export const TOOL_INPUT_SCHEMAS: {
  readonly [K in EnabledToolName]: z.ZodType<ToolInputs[K]>;
} = {
  getBusinessInformation: emptyArgsSchema,
  listServices: emptyArgsSchema,
  findFreeSlots: findFreeSlotsArgsSchema,
  listOwnBookings: emptyArgsSchema,
  prepareCustomerAction: prepareCustomerActionArgsSchema,
  createHold: createHoldArgsSchema,
  confirmHoldWithoutDeposit: confirmHoldWithoutDepositArgsSchema,
  cancelOwnBooking: cancelOwnBookingArgsSchema,
  rescheduleOwnBooking: rescheduleOwnBookingArgsSchema,
};

const rawProposalSchema = z.strictObject({
  name: z.string().min(1),
  arguments: z.unknown(),
});

const customerContextSchema = z.strictObject({
  tenantId: uuidSchema,
  connectionId: uuidSchema,
  conversationId: uuidSchema,
  requesterId: uuidSchema,
  sourceMessageIds: z.array(uuidSchema),
  controlRevision: z.string().min(1),
});

const operationContextSchema = z.strictObject({
  customer: customerContextSchema,
  batchId: uuidSchema.optional(),
  recoveryOnly: z.literal(true).optional(),
  requestId: uuidSchema,
  operationId: uuidSchema.optional(),
});

export function isEnabledToolName(name: string): name is EnabledToolName {
  return ENABLED_TOOL_SET.has(name);
}

export type ParsedToolProposal =
  | { readonly ok: true; readonly proposal: ToolProposal }
  | {
      readonly ok: false;
      readonly reason: 'unknown_tool' | 'invalid_arguments';
      readonly tool?: EnabledToolName;
    };

export function parseToolArguments<K extends EnabledToolName>(
  name: K,
  input: unknown,
):
  | { readonly ok: true; readonly value: ToolInputs[K] }
  | { readonly ok: false } {
  const parsed = TOOL_INPUT_SCHEMAS[name].safeParse(input);
  if (!parsed.success) {
    return { ok: false };
  }
  return { ok: true, value: parsed.data };
}

/**
 * Strict allowlist and argument gate for model-supplied proposals (D2A).
 * Rejects unknown, staff, deferred, or disabled tools and any unexpected field.
 */
export function parseToolProposal(input: unknown): ParsedToolProposal {
  const envelope = rawProposalSchema.safeParse(input);
  if (!envelope.success) {
    return { ok: false, reason: 'invalid_arguments' };
  }
  const { name, arguments: rawArgs } = envelope.data;
  if (!isEnabledToolName(name)) {
    return { ok: false, reason: 'unknown_tool' };
  }
  const parsedArgs = parseToolArguments(name, rawArgs);
  if (!parsedArgs.ok) {
    return { ok: false, reason: 'invalid_arguments', tool: name };
  }
  return {
    ok: true,
    proposal: {
      name,
      arguments: parsedArgs.value,
    } as ToolProposal,
  };
}

export function validateOperationContext(
  input: unknown,
):
  | { readonly ok: true; readonly context: OperationContext }
  | { readonly ok: false } {
  const parsed = operationContextSchema.safeParse(input);
  if (!parsed.success) {
    return { ok: false };
  }
  const { customer, requestId, operationId, batchId, recoveryOnly } =
    parsed.data;
  return {
    ok: true,
    context: Object.freeze({
      customer: Object.freeze({
        tenantId: customer.tenantId,
        connectionId: customer.connectionId,
        conversationId: customer.conversationId,
        requesterId: customer.requesterId,
        sourceMessageIds: [...customer.sourceMessageIds],
        controlRevision: customer.controlRevision,
      }),
      requestId,
      ...(batchId !== undefined ? { batchId } : {}),
      ...(recoveryOnly ? { recoveryOnly } : {}),
      ...(operationId !== undefined ? { operationId } : {}),
    }),
  };
}
