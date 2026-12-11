import { z } from "zod";
import { availabilityExceptionSchema, resourceSchema } from "./catalog.js";
import {
  boundedText,
  instantSchema,
  localDateSchema,
  moneySchema,
  phoneE164Schema,
  uuidSchema,
} from "./common.js";

import { createCustomerRequestSchema } from "./customers.js";

const nameSchema = boundedText(1, 120);
const namedRefSchema = z.strictObject({ id: uuidSchema, name: z.string() });
const depositRefundPolicySchema = z.enum(["NO_MONEY_BACK", "REFUND_POSSIBLE"]);

// The CON-02 request subset supported by the no-deposit increment.
export const createCrmBookingWithoutDepositRequestSchema = z.strictObject({
  customer: z.union([
    z.strictObject({ customerId: uuidSchema }),
    z.strictObject({ newCustomer: createCustomerRequestSchema }),
  ]),
  attendeeName: nameSchema.nullable().optional(),
  attendeePhone: phoneE164Schema.nullable().optional(),
  serviceId: uuidSchema,
  resourceId: uuidSchema.nullable(),
  startAt: instantSchema,
  acknowledgeBlockedCustomer: z.boolean().optional(),
});

const outcomeSchema = z.enum(["COMPLETED", "NO_SHOW"]);

export const recordOutcomeRequestSchema = z.strictObject({
  outcome: outcomeSchema,
});

export const correctOutcomeRequestSchema = recordOutcomeRequestSchema.extend({
  reason: boundedText(1, 500)
    .refine((value) => /\S/.test(value), {
      error: "Reason must contain a non-whitespace character",
    })
    .refine((value) => !value.includes("\u0000"), {
      error: "Reason must not contain a null character",
    }),
});

const depositAllocationSchema = z.strictObject({
  paymentId: uuidSchema,
  amount: moneySchema.refine((value) => value !== "0.00", {
    error: "Amount must be positive",
  }),
});

const depositEvidenceSchema = z.union([
  z.strictObject({ uploadId: uuidSchema }),
  z.strictObject({ text: boundedText(1, 2000) }),
]);

const depositInputSchema = z
  .strictObject({
    allocations: z.array(depositAllocationSchema).min(1).max(10).optional(),
    evidence: depositEvidenceSchema.optional(),
    declaredAmount: moneySchema.nullable().optional(),
  })
  .refine(
    ({ allocations, evidence }) =>
      allocations !== undefined || evidence !== undefined,
    {
      error: "Deposit needs evidence or allocations",
    },
  )
  .refine(
    ({ declaredAmount, evidence }) =>
      declaredAmount === undefined || evidence !== undefined,
    {
      path: ["declaredAmount"],
      error: "Declared amount needs evidence",
    },
  );

export const remainderWalkInRequestSchema =
  createCrmBookingWithoutDepositRequestSchema
    .pick({
      customer: true,
      attendeeName: true,
      serviceId: true,
      startAt: true,
      acknowledgeBlockedCustomer: true,
    })
    .extend({
      depositException: z
        .strictObject({ reason: boundedText(0, 500).nullable().optional() })
        .optional(),
      deposit: depositInputSchema.optional(),
    })
    .refine(
      ({ deposit, depositException }) =>
        deposit === undefined || depositException === undefined,
      {
        path: ["depositException"],
        error: "Deposit and deposit exception are mutually exclusive",
      },
    );

export type RecordOutcomeRequest = z.infer<typeof recordOutcomeRequestSchema>;
export type CorrectOutcomeRequest = z.infer<typeof correctOutcomeRequestSchema>;
export type RemainderWalkInRequest = z.infer<
  typeof remainderWalkInRequestSchema
>;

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
  depositRefundPolicy: depositRefundPolicySchema.nullable(),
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

// Proposed by OPE-02 (#98) for RES-03 (#92), to confirm with Gonza: the
// shapes of GET /bookings, GET /bookings/{id} and its events, as CON-02 §7.5
// and the OpenAPI describe them.

// Query of GET /bookings. `status` may repeat; `from` is inclusive and `to`
// exclusive, both on the start instant. A cursor is valid only with the
// filters that produced it (API-DM-05).
export const bookingListQuerySchema = z
  .strictObject({
    customerId: uuidSchema.optional(),
    status: z
      .union([bookingStatusSchema, z.array(bookingStatusSchema).max(7)])
      .optional()
      .transform((value) =>
        value === undefined ? [] : Array.isArray(value) ? value : [value],
      ),
    from: instantSchema.optional(),
    to: instantSchema.optional(),
    sort: z.enum(["startAt", "-startAt"]).default("startAt"),
    cursor: z.string().min(1).max(512).optional(),
    limit: z
      .string()
      .regex(/^[0-9]+$/, "Must contain only digits")
      .default("25")
      .transform(Number)
      .pipe(z.int().min(1).max(100)),
  })
  .refine(
    ({ from, to }) =>
      from === undefined ||
      to === undefined ||
      Date.parse(from) < Date.parse(to),
    { error: "Must be later than from", path: ["to"] },
  );

export const bookingPageSchema = z.strictObject({
  items: z.array(bookingSummarySchema),
  nextCursor: z.string().min(1).nullable(),
});

// Response of GET /bookings/{id} and of a 201 from POST /bookings.
export const bookingDetailSchema = z.strictObject({
  booking: bookingSummarySchema,
  attendeePhone: phoneE164Schema.nullable(),
  noticeMinutes: z.int().nonnegative(),
  depositRefundPolicy: depositRefundPolicySchema.nullable(),
  blockedException: z.boolean(),
  depositException: z.boolean(),
  createdByMembershipId: uuidSchema.nullable(),
  cancelReason: z.string().nullable(),
  createdAt: instantSchema,
  updatedAt: instantSchema,
});

const bookingChangeCauseSchema = z.enum([
  "CUSTOMER_REQUEST",
  "BUSINESS_OPERATIONAL",
]);
const bookingChangeReasonSchema = boundedText(1, 500);
const nonblankBookingChangeReasonSchema = boundedText(0, 500).refine(
  (reason) => reason.trim().length > 0,
  "A reason must contain at least one non-whitespace character",
);
const bookingChangeFields = {
  cause: bookingChangeCauseSchema,
  acceptLateConsequence: z.boolean().optional(),
  adminException: z
    .strictObject({ reason: nonblankBookingChangeReasonSchema })
    .optional(),
  expectedSourceSlot: z
    .strictObject({
      startAt: instantSchema,
      resourceId: uuidSchema,
    })
    .optional(),
};

export const cancelBookingRequestSchema = z.discriminatedUnion("cause", [
  z.strictObject({
    ...bookingChangeFields,
    cause: z.literal("CUSTOMER_REQUEST"),
    reason: bookingChangeReasonSchema.nullable().optional(),
  }),
  z.strictObject({
    ...bookingChangeFields,
    cause: z.literal("BUSINESS_OPERATIONAL"),
    reason: nonblankBookingChangeReasonSchema,
  }),
]);

export const rescheduleBookingRequestSchema = z.strictObject({
  ...bookingChangeFields,
  startAt: instantSchema,
  resourceId: uuidSchema.optional(),
  serviceId: uuidSchema.optional(),
});

const supplementalDepositSchema = z.strictObject({
  changeRequestId: uuidSchema,
  required: moneySchema.refine((amount) => amount !== "0.00"),
  allocated: moneySchema,
  missing: moneySchema,
  state: supplementalDepositStateSchema,
  requestedAt: instantSchema,
});

export const rescheduleResultSchema = z.strictObject({
  booking: bookingDetailSchema,
  previousSlot: z.strictObject({
    resourceId: uuidSchema,
    startAt: instantSchema,
    endAt: instantSchema,
  }),
  lateChange: z.boolean(),
  supplementalDeposit: supplementalDepositSchema.nullable(),
});

export const bookingActorKindSchema = z.enum([
  "CUSTOMER",
  "MEMBER",
  "AI",
  "SYSTEM",
]);

// One entry of the append-only history. `eventType` is free text (ERD
// `BookingEvent`); clients show unknown values as a generic change. Only a
// MEMBER actor names a membership, as the database check requires.
export const bookingEventSchema = z
  .strictObject({
    id: uuidSchema,
    eventType: z.string().min(1),
    fromStatus: bookingStatusSchema.nullable(),
    toStatus: bookingStatusSchema.nullable(),
    actorKind: bookingActorKindSchema,
    actorMembershipId: uuidSchema.nullable(),
    reason: z.string().nullable(),
    lateChangeKind: z.enum(["LATE_CANCELLATION", "LATE_RESCHEDULE"]).nullable(),
    occurredAt: instantSchema,
  })
  .refine(
    ({ actorKind, actorMembershipId }) =>
      (actorKind === "MEMBER") === (actorMembershipId !== null),
    {
      error: "Only a MEMBER actor has a membership",
      path: ["actorMembershipId"],
    },
  );

// Response of GET /bookings/{id}/events, ordered by occurrence. CON-02 does
// not paginate the history, and it is never empty: creating a booking always
// writes its CREATED event, the first one, with a null fromStatus.
export const bookingEventListSchema = z.strictObject({
  items: z.array(bookingEventSchema).min(1),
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
export type BookingListQuery = z.infer<typeof bookingListQuerySchema>;
export type BookingPage = z.infer<typeof bookingPageSchema>;
export type BookingDetail = z.infer<typeof bookingDetailSchema>;
export type CancelBookingRequest = z.infer<typeof cancelBookingRequestSchema>;
export type RescheduleBookingRequest = z.infer<
  typeof rescheduleBookingRequestSchema
>;
export type RescheduleResult = z.infer<typeof rescheduleResultSchema>;
export type BookingActorKind = z.infer<typeof bookingActorKindSchema>;
export type BookingEvent = z.infer<typeof bookingEventSchema>;
export type BookingEventList = z.infer<typeof bookingEventListSchema>;
export type AgendaQuery = z.infer<typeof agendaQuerySchema>;
export type AgendaException = z.infer<typeof agendaExceptionSchema>;
export type AgendaView = z.infer<typeof agendaViewSchema>;
export type FreeSlotsQuery = z.infer<typeof freeSlotsQuerySchema>;
export type FreeSlot = z.infer<typeof freeSlotSchema>;
export type FreeSlotList = z.infer<typeof freeSlotListSchema>;
