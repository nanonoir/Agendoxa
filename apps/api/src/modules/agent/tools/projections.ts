import { instantMicros } from '../contracts/conversation-runtime.js';
import type {
  AcquiredHold,
  BookingTerms,
  BusinessInformationOutput,
  CancelOwnBookingOutput,
  ConfirmHoldWithoutDepositOutput,
  CustomerBooking,
  CustomerBookingStatus,
  EnabledToolName,
  FindFreeSlotsOutput,
  FreeSlotItem,
  HoldPayment,
  ListOwnBookingsOutput,
  ListServicesOutput,
  PrepareCustomerActionOutput,
  PublicServiceItem,
  Refusal,
  RefusalCode,
  RescheduleOwnBookingOutput,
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
  'booking_changes_disabled',
  'deposit_required',
  'late_change_requires_acceptance',
  'reschedule_limit_reached',
  'service_change_not_allowed',
  'operation_id_conflict',
  'reconciliation_required',
  'action_not_available',
  'confirmation_invalid',
  'confirmation_expired',
  'confirmation_stale',
  'customer_evidence_required',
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

function projectBookingTerms(raw: unknown): BookingTerms | null {
  if (!isRecord(raw)) return null;
  if (
    typeof raw.totalPrice !== 'string' ||
    !MONEY_PATTERN.test(raw.totalPrice) ||
    !isNonEmptyString(raw.currency) ||
    typeof raw.requiredDeposit !== 'string' ||
    !MONEY_PATTERN.test(raw.requiredDeposit) ||
    !isNonEmptyString(raw.cancellationPolicy) ||
    !isNonEmptyString(raw.reschedulePolicy)
  ) {
    return null;
  }
  return {
    totalPrice: raw.totalPrice,
    currency: raw.currency,
    requiredDeposit: raw.requiredDeposit,
    cancellationPolicy: raw.cancellationPolicy,
    reschedulePolicy: raw.reschedulePolicy,
  };
}

function projectHoldPayment(raw: unknown): HoldPayment | null {
  if (!isRecord(raw)) return null;
  if (raw.kind === 'NOT_REQUIRED') return { kind: 'NOT_REQUIRED' };
  if (raw.kind === 'PERSONNEL_REQUIRED') return { kind: 'PERSONNEL_REQUIRED' };
  return null;
}

export function projectPrepareCustomerAction(
  raw: unknown,
): PrepareCustomerActionOutput | null {
  if (!isRecord(raw)) return null;
  if (
    typeof raw.confirmationId !== 'string' ||
    !UUID_PATTERN.test(raw.confirmationId) ||
    !isNonEmptyString(raw.summary)
  ) {
    return null;
  }
  if (raw.lateConsequence !== undefined) {
    if (
      !isRecord(raw.lateConsequence) ||
      !isNonEmptyString(raw.lateConsequence.notice) ||
      typeof raw.lateConsequence.acceptanceId !== 'string' ||
      !UUID_PATTERN.test(raw.lateConsequence.acceptanceId)
    ) {
      return null;
    }
    return {
      confirmationId: raw.confirmationId,
      summary: raw.summary,
      lateConsequence: {
        notice: raw.lateConsequence.notice,
        acceptanceId: raw.lateConsequence.acceptanceId,
      },
    };
  }
  return { confirmationId: raw.confirmationId, summary: raw.summary };
}

export function projectAcquiredHold(raw: unknown): AcquiredHold | null {
  if (!isRecord(raw)) return null;
  const booking = projectCustomerBooking(raw.booking);
  const terms = projectBookingTerms(raw.terms);
  const payment = projectHoldPayment(raw.payment);
  if (
    !booking ||
    !terms ||
    !payment ||
    !isInstant(raw.holdExpiresAt) ||
    typeof raw.confirmationId !== 'string' ||
    !UUID_PATTERN.test(raw.confirmationId)
  ) {
    return null;
  }
  return {
    booking,
    terms,
    holdExpiresAt: raw.holdExpiresAt,
    confirmationId: raw.confirmationId,
    payment,
  };
}

export function projectConfirmHold(
  raw: unknown,
): ConfirmHoldWithoutDepositOutput | null {
  if (
    !isRecord(raw) ||
    typeof raw.bookingId !== 'string' ||
    !UUID_PATTERN.test(raw.bookingId) ||
    raw.status !== 'CONFIRMED'
  ) {
    return null;
  }
  return { bookingId: raw.bookingId, status: 'CONFIRMED' };
}

export function projectCancelOwnBooking(
  raw: unknown,
): CancelOwnBookingOutput | null {
  if (
    !isRecord(raw) ||
    typeof raw.bookingId !== 'string' ||
    !UUID_PATTERN.test(raw.bookingId) ||
    raw.status !== 'CANCELLED' ||
    (raw.financialHandling !== 'NONE' &&
      raw.financialHandling !== 'PERSONNEL_REQUIRED')
  ) {
    return null;
  }
  return {
    bookingId: raw.bookingId,
    status: 'CANCELLED',
    financialHandling: raw.financialHandling,
  };
}

export function projectRescheduleOwnBooking(
  raw: unknown,
): RescheduleOwnBookingOutput | null {
  if (!isRecord(raw) || raw.supplementalDeposit !== null) return null;
  const booking = projectCustomerBooking(raw.booking);
  const terms = projectBookingTerms(raw.terms);
  if (!booking || !terms) return null;
  return { booking, terms, supplementalDeposit: null };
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
    case 'prepareCustomerAction':
      return projectPrepareCustomerAction(raw) as ToolOutputs[K] | null;
    case 'createHold':
      return projectAcquiredHold(raw) as ToolOutputs[K] | null;
    case 'confirmHoldWithoutDeposit':
      return projectConfirmHold(raw) as ToolOutputs[K] | null;
    case 'cancelOwnBooking':
      return projectCancelOwnBooking(raw) as ToolOutputs[K] | null;
    case 'rescheduleOwnBooking':
      return projectRescheduleOwnBooking(raw) as ToolOutputs[K] | null;
  }
}
