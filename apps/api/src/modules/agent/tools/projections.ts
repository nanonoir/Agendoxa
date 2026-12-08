import { instantMicros } from '../contracts/conversation-runtime.js';
import type {
  BusinessInformationOutput,
  CustomerBooking,
  CustomerBookingStatus,
  EnabledToolName,
  FindFreeSlotsOutput,
  FreeSlotItem,
  ListOwnBookingsOutput,
  ListServicesOutput,
  PublicServiceItem,
  Refusal,
  RefusalCode,
  ResourceSelection,
  SlotSelection,
  ToolOutputs,
  Uuid,
} from './contracts.js';

const REFUSAL_CODES = new Set<RefusalCode>([
  'validation',
  'unauthorized',
  'forbidden',
  'not_found',
  'conflict',
  'rule_violation',
  'external_dependency',
  'internal',
]);

/**
 * Closed allowlist of customer-safe refusal reasons (CON-02 §10, CON-03 §6).
 * Internal labels (e.g. BLOCKED, FULL_PREPAYMENT, admin_only, SQL/stack text)
 * are stripped and never forwarded to the model or draft producer.
 */
const SAFE_REFUSAL_REASONS = new Set<string>([
  'unknown_tool',
  'invalid_arguments',
  'invalid_context',
  'unauthorized_connection',
  'connection_paused',
  'connection_retired',
  'ai_disabled',
  'control_superseded',
  'takeover_active',
  'requester_not_found',
  'authority_unavailable',
  'tool_unavailable',
  'tool_execution_failed',
  'invalid_tool_output',
  'range_too_large',
  'inactive_service',
  'inactive_resource',
  'incompatible_resource',
  'outside_open_hours',
  'slot_in_past',
  'booking_lead_not_met',
  'future_booking_limit_reached',
  'slot_unavailable',
  'state_changed',
  'requester_not_eligible',
  'deposit_required',
  'late_change_requires_acceptance',
  'reschedule_limit_reached',
  'operation_id_conflict',
  'reconciliation_required',
  'action_not_available',
  'confirmation_invalid',
  'confirmation_expired',
]);

const MONEY_PATTERN = /^\d+(?:\.\d{1,2})?$/;
const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

export function sanitizeRefusal(
  raw: unknown,
  fallbackRequestId: Uuid,
): Refusal {
  if (!isRecord(raw) || typeof raw.code !== 'string') {
    return {
      code: 'internal',
      reason: 'invalid_tool_output',
      requestId: fallbackRequestId,
    };
  }
  const code = REFUSAL_CODES.has(raw.code as RefusalCode)
    ? (raw.code as RefusalCode)
    : 'internal';
  const reason =
    typeof raw.reason === 'string' && SAFE_REFUSAL_REASONS.has(raw.reason)
      ? raw.reason
      : undefined;
  return {
    code,
    ...(reason !== undefined ? { reason } : {}),
    requestId: fallbackRequestId,
  };
}

/** Explicit field-allowlist projection for public business info (D2A). */
export function projectBusinessInformation(
  raw: unknown,
): BusinessInformationOutput | null {
  if (!isRecord(raw)) return null;
  if (!isNonEmptyString(raw.name) || !isNonEmptyString(raw.timezone)) {
    return null;
  }
  if (
    !Array.isArray(raw.informationalHours) ||
    !raw.informationalHours.every(isNonEmptyString)
  ) {
    return null;
  }
  if (raw.whatsappLink !== undefined && !isNonEmptyString(raw.whatsappLink)) {
    return null;
  }
  return {
    name: raw.name,
    timezone: raw.timezone,
    informationalHours: [...raw.informationalHours],
    ...(raw.whatsappLink !== undefined
      ? { whatsappLink: raw.whatsappLink }
      : {}),
  };
}

/** Explicit field-allowlist projection for public service list (D2A). */
export function projectServiceList(raw: unknown): ListServicesOutput | null {
  if (!isRecord(raw) || !Array.isArray(raw.items)) return null;
  const items: PublicServiceItem[] = [];
  for (const entry of raw.items) {
    if (!isRecord(entry)) return null;
    if (
      typeof entry.id !== 'string' ||
      !UUID_PATTERN.test(entry.id) ||
      !isNonEmptyString(entry.name) ||
      typeof entry.durationMinutes !== 'number' ||
      !Number.isInteger(entry.durationMinutes) ||
      entry.durationMinutes <= 0 ||
      typeof entry.price !== 'string' ||
      !MONEY_PATTERN.test(entry.price)
    ) {
      return null;
    }
    items.push({
      id: entry.id,
      name: entry.name,
      durationMinutes: entry.durationMinutes,
      price: entry.price,
    });
  }
  return { items };
}

const BOOKING_STATUSES = new Set<CustomerBookingStatus>([
  'HOLD',
  'PENDING_PAYMENT_REVIEW',
  'CONFIRMED',
]);

function isInstant(value: unknown): value is string {
  return typeof value === 'string' && instantMicros(value) !== undefined;
}

function projectResourceSelection(raw: unknown): ResourceSelection | null {
  if (!isRecord(raw)) return null;
  if (raw.mode === 'ANY') return { mode: 'ANY' };
  if (
    raw.mode === 'SPECIFIC' &&
    typeof raw.resourceId === 'string' &&
    UUID_PATTERN.test(raw.resourceId)
  ) {
    return { mode: 'SPECIFIC', resourceId: raw.resourceId };
  }
  return null;
}

export function projectSlotSelection(raw: unknown): SlotSelection | null {
  if (!isRecord(raw)) return null;
  if (
    typeof raw.serviceId !== 'string' ||
    !UUID_PATTERN.test(raw.serviceId) ||
    !isInstant(raw.startAt)
  ) {
    return null;
  }
  const resource = projectResourceSelection(raw.resource);
  if (!resource) return null;
  return { serviceId: raw.serviceId, resource, startAt: raw.startAt };
}

export function projectCustomerBooking(raw: unknown): CustomerBooking | null {
  if (!isRecord(raw)) return null;
  if (
    typeof raw.id !== 'string' ||
    !UUID_PATTERN.test(raw.id) ||
    !isNonEmptyString(raw.serviceName) ||
    !isNonEmptyString(raw.resourceName) ||
    !isInstant(raw.startAt) ||
    !isInstant(raw.endAt) ||
    typeof raw.status !== 'string' ||
    !BOOKING_STATUSES.has(raw.status as CustomerBookingStatus)
  ) {
    return null;
  }
  if (raw.attendeeName !== undefined && !isNonEmptyString(raw.attendeeName)) {
    return null;
  }
  return {
    id: raw.id,
    serviceName: raw.serviceName,
    resourceName: raw.resourceName,
    startAt: raw.startAt,
    endAt: raw.endAt,
    ...(raw.attendeeName !== undefined
      ? { attendeeName: raw.attendeeName }
      : {}),
    status: raw.status as CustomerBookingStatus,
  };
}

export function projectFreeSlots(raw: unknown): FindFreeSlotsOutput | null {
  if (!isRecord(raw) || !Array.isArray(raw.items)) return null;
  const items: FreeSlotItem[] = [];
  for (const entry of raw.items) {
    if (!isRecord(entry)) return null;
    const selection = projectSlotSelection(entry.selection);
    if (
      !selection ||
      !isInstant(entry.endAt) ||
      typeof entry.price !== 'string' ||
      !MONEY_PATTERN.test(entry.price)
    ) {
      return null;
    }
    items.push({ selection, endAt: entry.endAt, price: entry.price });
  }
  return { items };
}

export function projectOwnBookings(raw: unknown): ListOwnBookingsOutput | null {
  if (!isRecord(raw) || !Array.isArray(raw.items)) return null;
  const items: CustomerBooking[] = [];
  for (const entry of raw.items) {
    const projected = projectCustomerBooking(entry);
    if (!projected) return null;
    items.push(projected);
  }
  return { items };
}

export function projectToolOutput<K extends EnabledToolName>(
  tool: K,
  raw: unknown,
): ToolOutputs[K] | null {
  switch (tool) {
    case 'getBusinessInformation':
      return projectBusinessInformation(raw) as ToolOutputs[K] | null;
    case 'listServices':
      return projectServiceList(raw) as ToolOutputs[K] | null;
    case 'findFreeSlots':
      return projectFreeSlots(raw) as ToolOutputs[K] | null;
    case 'listOwnBookings':
      return projectOwnBookings(raw) as ToolOutputs[K] | null;
  }
}
