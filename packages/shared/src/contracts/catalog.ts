import { z } from "zod";
import {
  instantSchema,
  localDateSchema,
  moneySchema,
  uuidSchema,
} from "./common.js";

// Respuesta de GET /api/v1/public/businesses/{slug}/services (listPublicServices).
// Estrictos como `additionalProperties: false` del OpenAPI.
export const publicServiceSchema = z.strictObject({
  id: uuidSchema,
  name: z.string(),
  description: z.string().nullable(),
  durationMinutes: z.int().min(1),
  price: moneySchema,
});

export const publicServiceListSchema = z.strictObject({
  items: z.array(publicServiceSchema),
});

export type PublicService = z.infer<typeof publicServiceSchema>;
export type PublicServiceList = z.infer<typeof publicServiceListSchema>;

// Catálogo administrativo de CON-02 §7.3.
export const serviceSchema = publicServiceSchema.extend({
  isActive: z.boolean(),
});

export const serviceListSchema = z.strictObject({
  items: z.array(serviceSchema),
});

const catalogTextSchema = z
  .string()
  .refine(
    (value) => !value.includes("\u0000"),
    "Must not contain a NUL character",
  );
const catalogNameSchema = catalogTextSchema.min(1).max(120);
const preferenceOrderSchema = z.int32().nonnegative().nullable();
const resourceKindSchema = z.enum(["PROFESSIONAL", "PHYSICAL"]);

export const catalogIncludeInactiveSchema = z
  .enum(["true", "false"])
  .default("false")
  .transform((value) => value === "true");

export const catalogIdempotencyKeySchema = z
  .string()
  .regex(/^[A-Za-z0-9_-]{16,128}$/, "Must be a valid Idempotency-Key");

export const createServiceRequestSchema = z.strictObject({
  name: catalogNameSchema,
  description: catalogTextSchema.max(2000).nullable().optional(),
  durationMinutes: z.int().min(1).max(1440),
  price: moneySchema,
});

export const updateServiceRequestSchema = createServiceRequestSchema
  .partial()
  .extend({ isActive: z.boolean().optional() })
  .refine(
    (patch) => Object.values(patch).some((value) => value !== undefined),
    {
      message: "Provide at least one field to update",
    },
  );

export const resourceSchema = z.strictObject({
  id: uuidSchema,
  name: z.string(),
  kind: resourceKindSchema,
  isActive: z.boolean(),
  preferenceOrder: preferenceOrderSchema,
});

export const resourceListSchema = z.strictObject({
  items: z.array(resourceSchema),
});

export const createResourceRequestSchema = z.strictObject({
  name: catalogNameSchema,
  kind: resourceKindSchema,
  preferenceOrder: preferenceOrderSchema.optional(),
});

export const updateResourceRequestSchema = z
  .strictObject({
    name: catalogNameSchema.optional(),
    isActive: z.boolean().optional(),
    preferenceOrder: preferenceOrderSchema.optional(),
  })
  .refine(
    (patch) => Object.values(patch).some((value) => value !== undefined),
    {
      message: "Provide at least one field to update",
    },
  );

// Bloqueo o apertura puntual de un calendario (CON-02 §7.4, schema
// `AvailabilityException`). Intervalo semiabierto [startAt, endAt).
export const availabilityExceptionKindSchema = z.enum(["BLOCK", "OPENING"]);

export const availabilityExceptionSchema = z.strictObject({
  id: uuidSchema,
  calendarId: uuidSchema,
  kind: availabilityExceptionKindSchema,
  startAt: instantSchema,
  endAt: instantSchema,
  reason: z.string().nullable(),
  createdByMembershipId: uuidSchema,
});

export const calendarSchema = z.discriminatedUnion("scope", [
  z.strictObject({
    id: uuidSchema,
    scope: z.literal("TENANT"),
    resourceId: z.null(),
  }),
  z.strictObject({
    id: uuidSchema,
    scope: z.literal("RESOURCE"),
    resourceId: uuidSchema,
  }),
]);

export const calendarListSchema = z.strictObject({
  items: z.array(calendarSchema),
});

const weekdaySchema = z.enum([
  "MONDAY",
  "TUESDAY",
  "WEDNESDAY",
  "THURSDAY",
  "FRIDAY",
  "SATURDAY",
  "SUNDAY",
]);
const localTimeSchema = z.string().regex(/^([01][0-9]|2[0-3]):[0-5][0-9]$/);

const weeklyRuleSchema = z
  .strictObject({
    weekday: weekdaySchema,
    startTime: localTimeSchema,
    endTime: z.union([localTimeSchema, z.literal("24:00")]),
  })
  .refine(({ startTime, endTime }) => startTime < endTime, {
    error: "Must be later than startTime",
    path: ["endTime"],
  });

export type WeeklyRule = z.infer<typeof weeklyRuleSchema>;

/** Returns original indices of validated rules that overlap a preceding rule in start-time order. */
export function findOverlappingWeeklyRuleIndexes(
  rules: readonly WeeklyRule[],
): number[] {
  const ordered = rules
    .map((rule, index) => ({ ...rule, index }))
    .sort(
      (a, b) =>
        a.weekday.localeCompare(b.weekday) ||
        a.startTime.localeCompare(b.startTime),
    );
  const maxEndByWeekday = new Map<WeeklyRule["weekday"], string>();
  const overlaps: number[] = [];

  for (const { weekday, startTime, endTime, index } of ordered) {
    const maxEnd = maxEndByWeekday.get(weekday);
    if (maxEnd !== undefined && startTime < maxEnd) {
      overlaps.push(index);
    }
    if (maxEnd === undefined || endTime > maxEnd) {
      maxEndByWeekday.set(weekday, endTime);
    }
  }
  return overlaps;
}

export const weeklyRulesSchema = z
  .strictObject({
    rules: z.array(weeklyRuleSchema).max(70),
  })
  .superRefine(({ rules }, context) => {
    for (const index of findOverlappingWeeklyRuleIndexes(rules)) {
      context.addIssue({
        code: "custom",
        path: ["rules", index, "startTime"],
        message: "Must not overlap another rule on this weekday",
      });
    }
  });

export const availabilityExceptionListSchema = z.strictObject({
  items: z.array(availabilityExceptionSchema),
});

export const availabilityExceptionsQuerySchema = z
  .strictObject({
    from: instantSchema,
    to: instantSchema,
    calendarId: uuidSchema.optional(),
  })
  .refine(({ from, to }) => Date.parse(from) < Date.parse(to), {
    error: "Must be later than from",
    path: ["to"],
  });

const instantRangeSchema = z.strictObject({
  startAt: instantSchema,
  endAt: instantSchema,
});

export const createAvailabilityExceptionRequestSchema = instantRangeSchema
  .extend({
    calendarId: uuidSchema,
    kind: availabilityExceptionKindSchema,
    reason: catalogTextSchema.max(500).nullable().optional(),
  })
  .refine(({ startAt, endAt }) => Date.parse(startAt) < Date.parse(endAt), {
    error: "Must be later than startAt",
    path: ["endAt"],
  });

export const resourceWindowsQuerySchema = z
  .strictObject({
    from: localDateSchema,
    to: localDateSchema,
  })
  .refine(({ from, to }) => from <= to, {
    error: "Must not be earlier than from",
    path: ["to"],
  })
  .refine(
    ({ from, to }) => Date.parse(to) - Date.parse(from) < 31 * 86_400_000,
    {
      error: "Must cover at most 31 days",
      path: ["to"],
      params: { reason: "range_too_large" },
    },
  );

export const resourceWindowsSchema = z.strictObject({
  resourceId: uuidSchema,
  windows: z.array(
    instantRangeSchema.refine(
      ({ startAt, endAt }) => Date.parse(startAt) < Date.parse(endAt),
      { error: "Must be later than startAt", path: ["endAt"] },
    ),
  ),
});

export type Service = z.infer<typeof serviceSchema>;
export type ServiceList = z.infer<typeof serviceListSchema>;
export type CreateServiceRequest = z.infer<typeof createServiceRequestSchema>;
export type UpdateServiceRequest = z.infer<typeof updateServiceRequestSchema>;
export type Resource = z.infer<typeof resourceSchema>;
export type ResourceList = z.infer<typeof resourceListSchema>;
export type CreateResourceRequest = z.infer<typeof createResourceRequestSchema>;
export type UpdateResourceRequest = z.infer<typeof updateResourceRequestSchema>;
export type AvailabilityExceptionKind = z.infer<
  typeof availabilityExceptionKindSchema
>;
export type AvailabilityException = z.infer<typeof availabilityExceptionSchema>;
export type Calendar = z.infer<typeof calendarSchema>;
export type CalendarList = z.infer<typeof calendarListSchema>;
export type WeeklyRules = z.infer<typeof weeklyRulesSchema>;
export type AvailabilityExceptionList = z.infer<
  typeof availabilityExceptionListSchema
>;
export type AvailabilityExceptionsQuery = z.infer<
  typeof availabilityExceptionsQuerySchema
>;
export type CreateAvailabilityExceptionRequest = z.infer<
  typeof createAvailabilityExceptionRequestSchema
>;
export type ResourceWindowsQuery = z.infer<typeof resourceWindowsQuerySchema>;
export type ResourceWindows = z.infer<typeof resourceWindowsSchema>;

// Políticas de reserva de CON-02 §7.3 y asignación de recursos de §11.2.
const policyNumberSchema = z.int32().nonnegative();
const futureBookingLimitSchema = z.int32().positive().nullable();
const depositRefundPolicySchema = z
  .enum(["NO_MONEY_BACK", "REFUND_POSSIBLE"])
  .nullable();

export const depositRuleSchema = z.discriminatedUnion("mode", [
  z.strictObject({ mode: z.literal("DISABLED"), value: z.null() }),
  z.strictObject({
    mode: z.literal("FIXED"),
    value: moneySchema.refine((value) => value !== "0.00", "Must be positive"),
  }),
  z.strictObject({
    mode: z.literal("PERCENTAGE"),
    value: z
      .string()
      .regex(/^(100\.00|0\.(0[1-9]|[1-9][0-9])|[1-9][0-9]?\.[0-9]{2})$/),
  }),
]);

export const overridePolicyFieldsSchema = z.strictObject({
  noticeMinutes: policyNumberSchema.nullable(),
  reminderLeadMinutes: policyNumberSchema.nullable(),
  deposit: depositRuleSchema.nullable(),
  depositRefundPolicy: depositRefundPolicySchema,
  rescheduleLimit: policyNumberSchema.nullable(),
});

export const tenantPolicyFieldsSchema = overridePolicyFieldsSchema.extend({
  bookingLeadMinutes: policyNumberSchema.nullable(),
  futureBookingLimit: futureBookingLimitSchema,
});

export const bookingPolicySchema = z.discriminatedUnion("scope", [
  z.strictObject({
    id: uuidSchema,
    scope: z.literal("TENANT"),
    serviceId: z.null(),
    resourceId: z.null(),
    fields: tenantPolicyFieldsSchema,
  }),
  z.strictObject({
    id: uuidSchema,
    scope: z.literal("SERVICE"),
    serviceId: uuidSchema,
    resourceId: z.null(),
    fields: overridePolicyFieldsSchema,
  }),
  z.strictObject({
    id: uuidSchema,
    scope: z.literal("RESOURCE"),
    serviceId: z.null(),
    resourceId: uuidSchema,
    fields: overridePolicyFieldsSchema,
  }),
]);

export const bookingPolicyListSchema = z.strictObject({
  items: z.array(bookingPolicySchema),
});

export const effectiveBookingPolicyQuerySchema = z.strictObject({
  serviceId: uuidSchema,
  resourceId: uuidSchema,
});

export const policySourceSchema = z.enum([
  "RESOURCE",
  "SERVICE",
  "TENANT",
  "DEFAULT",
]);
const tenantPolicySourceSchema = z.enum(["TENANT", "DEFAULT"]);

export const effectiveBookingPolicySchema = tenantPolicyFieldsSchema.extend({
  ...effectiveBookingPolicyQuerySchema.shape,
  noticeMinutes: policyNumberSchema,
  bookingLeadMinutes: policyNumberSchema,
  deposit: depositRuleSchema,
  sources: z.strictObject({
    noticeMinutes: policySourceSchema,
    bookingLeadMinutes: tenantPolicySourceSchema,
    reminderLeadMinutes: policySourceSchema,
    deposit: policySourceSchema,
    depositRefundPolicy: policySourceSchema,
    rescheduleLimit: policySourceSchema,
    futureBookingLimit: tenantPolicySourceSchema,
  }),
});

export const resourceAssignmentSchema = z.strictObject({
  mode: z.enum(["PREFERENCE_ORDER", "ROTATION"]),
});

export type DepositRule = z.infer<typeof depositRuleSchema>;
export type OverridePolicyFields = z.infer<typeof overridePolicyFieldsSchema>;
export type TenantPolicyFields = z.infer<typeof tenantPolicyFieldsSchema>;
export type BookingPolicy = z.infer<typeof bookingPolicySchema>;
export type BookingPolicyList = z.infer<typeof bookingPolicyListSchema>;
export type EffectiveBookingPolicyQuery = z.infer<
  typeof effectiveBookingPolicyQuerySchema
>;
export type PolicySource = z.infer<typeof policySourceSchema>;
export type EffectiveBookingPolicy = z.infer<
  typeof effectiveBookingPolicySchema
>;
export type ResourceAssignment = z.infer<typeof resourceAssignmentSchema>;
