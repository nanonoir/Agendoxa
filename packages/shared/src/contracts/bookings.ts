import { z } from "zod";
import { moneySchema, uuidSchema } from "./common.js";

const instantSchema = z.iso
  .datetime()
  .refine(
    (value) => /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/.test(value),
    "Must be a UTC instant with seconds and up to three fractional digits",
  );
const phoneSchema = z.string().regex(/^\+[1-9][0-9]{1,14}$/);
const nameSchema = z.string().min(1).max(120);
const namedRefSchema = z.strictObject({ id: uuidSchema, name: z.string() });

// The CON-02 request subset supported by the no-deposit increment.
export const createCrmBookingWithoutDepositRequestSchema = z.strictObject({
  customer: z.union([
    z.strictObject({ customerId: uuidSchema }),
    z.strictObject({
      newCustomer: z.strictObject({
        fullName: nameSchema,
        phone: phoneSchema.nullable().optional(),
      }),
    }),
  ]),
  attendeeName: nameSchema.nullable().optional(),
  attendeePhone: phoneSchema.nullable().optional(),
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
  attendeePhone: phoneSchema.nullable(),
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
