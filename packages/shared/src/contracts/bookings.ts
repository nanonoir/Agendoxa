import { z } from "zod";
import { availabilityExceptionSchema, resourceSchema } from "./catalog.js";
import {
  instantSchema,
  localDateSchema,
  moneySchema,
  phoneE164Schema,
  uuidSchema,
} from "./common.js";

const nameSchema = z.string().min(1).max(120);
const namedRefSchema = z.strictObject({ id: uuidSchema, name: z.string() });

// The CON-02 request subset supported by the no-deposit increment.
export const createCrmBookingWithoutDepositRequestSchema = z.strictObject({
  customer: z.union([
    z.strictObject({ customerId: uuidSchema }),
    z.strictObject({
      newCustomer: z.strictObject({
        fullName: nameSchema,
        phone: phoneE164Schema.nullable().optional(),
      }),
    }),
  ]),
  attendeeName: nameSchema.nullable().optional(),
  attendeePhone: phoneE164Schema.nullable().optional(),
  serviceId: uuidSchema,
  resourceId: uuidSchema.nullable(),
  startAt: instantSchema,
  acknowledgeBlockedCustomer: z.boolean().optional(),
});

export const confirmedCrmBookingWithoutDepositSchema = z.strictObject({
  booking: z.strictObject({
    id: uuidSchema,
    status: z.literal("CONFIRMED"),
    origin: z.literal("CRM"),
    customer: z.strictObject({
      id: uuidSchema,
      fullName: z.string().nullable(),
    }),
    attendeeName: z.string().nullable(),
    service: namedRefSchema,
    resource: namedRefSchema,
    startAt: instantSchema,
    endAt: instantSchema,
    agreedPrice: moneySchema,
    requiredDeposit: z.null(),
    depositState: z.literal("NOT_REQUIRED"),
    supplementalDepositState: z.null(),
    pendingOperationalClose: z.literal(false),
    holdExpiresAt: z.null(),
  }),
  attendeePhone: phoneE164Schema.nullable(),
  noticeMinutes: z.int().nonnegative(),
  depositRefundPolicy: z.enum(["NO_MONEY_BACK", "REFUND_POSSIBLE"]).nullable(),
  blockedException: z.boolean(),
  depositException: z.literal(false),
  createdByMembershipId: uuidSchema,
  cancelReason: z.null(),
  createdAt: instantSchema,
  updatedAt: instantSchema,
});

export type CreateCrmBookingWithoutDepositRequest = z.infer<
  typeof createCrmBookingWithoutDepositRequestSchema
>;
export type ConfirmedCrmBookingWithoutDeposit = z.infer<
  typeof confirmedCrmBookingWithoutDepositSchema
>;

// CON-02 API-DM-13: the seven booking statuses. Derived conditions are
// separate read-only fields of the booking summary, never statuses.
export const bookingStatusSchema = z.enum([
  "HOLD",
  "PENDING_PAYMENT_REVIEW",
  "CONFIRMED",
  "CANCELLED",
  "EXPIRED",
  "COMPLETED",
  "NO_SHOW",
]);

// Initial-deposit condition; the precedence between values is the backend's
// (API-DM-13). Clients keep a default branch for values added later.
export const depositStateSchema = z.enum([
  "NOT_REQUIRED",
  "AWAITING_EVIDENCE",
  "UNDER_REVIEW",
  "CORRECTION_WINDOW",
  "PARTIAL",
  "UNALLOCATED",
  "MET",
  "ADMIN_EXCEPTION",
]);

// Additional deposit after a permitted reschedule (API-DM-21).
export const supplementalDepositStateSchema = z.enum([
  "REQUESTED",
  "UNDER_REVIEW",
  "MET",
  "NOT_COLLECTED",
]);

export const bookingSummarySchema = z.strictObject({
  id: uuidSchema,
  status: bookingStatusSchema,
  origin: z.enum(["WHATSAPP", "CRM"]),
  customer: z.strictObject({
    id: uuidSchema,
    fullName: z.string().nullable(),
  }),
  attendeeName: z.string().nullable(),
  service: namedRefSchema,
  resource: namedRefSchema,
  startAt: instantSchema,
  endAt: instantSchema,
  agreedPrice: moneySchema,
  requiredDeposit: moneySchema.nullable(),
  depositState: depositStateSchema,
  supplementalDepositState: supplementalDepositStateSchema.nullable(),
  pendingOperationalClose: z.boolean(),
  holdExpiresAt: instantSchema.nullable(),
});

// Agenda and free slots accept at most 14 local days, both ends inclusive
// (API-DM-05). The API answers a longer range with reason `range_too_large`.
export const AGENDA_MAX_DAYS = 14;

function localDayCount(from: string, to: string) {
  return (Date.parse(to) - Date.parse(from)) / 86_400_000 + 1;
}

const localDayRangeSchema = z
  .strictObject({ from: localDateSchema, to: localDateSchema })
  .refine(({ from, to }) => from <= to, {
    error: "Must not be earlier than from",
    path: ["to"],
  })
  .refine(({ from, to }) => localDayCount(from, to) <= AGENDA_MAX_DAYS, {
    error: `Must cover at most ${AGENDA_MAX_DAYS} days`,
    path: ["to"],
    params: { reason: "range_too_large" },
  });

// Agenda accepts repeated resource IDs. Free-slots takes one optional ID.
export const agendaQuerySchema = localDayRangeSchema.safeExtend({
  resourceId: z
    .union([uuidSchema, z.array(uuidSchema).max(50)])
    .optional()
    .transform((value) =>
      value === undefined ? [] : Array.isArray(value) ? value : [value],
    ),
});

export const freeSlotsQuerySchema = localDayRangeSchema.safeExtend({
  serviceId: uuidSchema,
  resourceId: uuidSchema.optional(),
});

export const freeSlotSchema = z.strictObject({
  resourceId: uuidSchema,
  startAt: instantSchema,
  endAt: instantSchema,
});

export const freeSlotListSchema = z.strictObject({
  serviceId: uuidSchema,
  items: z.array(freeSlotSchema),
});

// Proposal of OPE-01, to confirm with Gonza and Nahuel: an agenda exception
// also names the resource whose calendar it changes, or null for the tenant
// calendar, so the CRM can place it without reading every calendar.
export const agendaExceptionSchema = availabilityExceptionSchema.extend({
  resourceId: uuidSchema.nullable(),
});

// Response of GET /agenda (CU-21). `bookings` holds occupying and terminal
// bookings in range; CANCELLED and EXPIRED are omitted.
export const agendaViewSchema = z.strictObject({
  from: localDateSchema,
  to: localDateSchema,
  timezone: z.string(),
  resources: z.array(resourceSchema),
  bookings: z.array(bookingSummarySchema),
  exceptions: z.array(agendaExceptionSchema),
});

export type BookingStatus = z.infer<typeof bookingStatusSchema>;
export type DepositState = z.infer<typeof depositStateSchema>;
export type SupplementalDepositState = z.infer<
  typeof supplementalDepositStateSchema
>;
export type BookingSummary = z.infer<typeof bookingSummarySchema>;
export type AgendaQuery = z.infer<typeof agendaQuerySchema>;
export type AgendaException = z.infer<typeof agendaExceptionSchema>;
export type AgendaView = z.infer<typeof agendaViewSchema>;
export type FreeSlotsQuery = z.infer<typeof freeSlotsQuerySchema>;
export type FreeSlot = z.infer<typeof freeSlotSchema>;
export type FreeSlotList = z.infer<typeof freeSlotListSchema>;
