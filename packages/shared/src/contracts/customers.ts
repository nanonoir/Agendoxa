import { z } from "zod";
import { instantSchema, phoneE164Schema, uuidSchema } from "./common.js";

function boundedText(min: number, max: number) {
  return z.string().refine(
    (value) => {
      const length = Array.from(value).length;
      return length >= min && length <= max;
    },
    { error: "Must contain between " + min + " and " + max + " characters" },
  );
}

const fullNameSchema = boundedText(1, 120);
const reasonSchema = boundedText(1, 500);

export const customerListQuerySchema = z.strictObject({
  query: boundedText(2, 100).optional(),
  cursor: boundedText(1, 512).optional(),
  limit: z
    .string()
    .regex(/^[0-9]+$/, "Must contain only digits")
    .default("25")
    .transform(Number)
    .pipe(z.int().min(1).max(100)),
});

export const restrictionKindSchema = z.enum(["FULL_PREPAYMENT", "BLOCKED"]);

const customerFields = {
  id: uuidSchema,
  fullName: z.string().nullable(),
  phone: phoneE164Schema.nullable(),
  currentRestriction: restrictionKindSchema.nullable(),
};

export const customerIndicatorsSchema = z.strictObject({
  noShowCount: z.int().min(0),
  lateCancellationCount: z.int().min(0),
  lateRescheduleCount: z.int().min(0),
  problematic: z.boolean(),
});

export const customerSummarySchema = z.strictObject({
  ...customerFields,
  problematic: z.boolean(),
});

const contactPreferenceSchema = z.enum(["UNSET", "ACCEPTED", "REFUSED"]);

export const customerDetailSchema = z.strictObject({
  ...customerFields,
  reminderPreference: contactPreferenceSchema,
  waitlistPreference: contactPreferenceSchema,
  deletionStatus: z.enum(["NONE", "REQUESTED", "EXECUTED"]),
  deletionDueAt: instantSchema.nullable(),
  indicators: customerIndicatorsSchema,
  createdAt: instantSchema,
});

export const customerPageSchema = z.strictObject({
  items: z.array(customerSummarySchema),
  nextCursor: z.string().nullable(),
});

export const createCustomerRequestSchema = z.strictObject({
  fullName: fullNameSchema,
  phone: phoneE164Schema.nullable().optional(),
});

export const updateCustomerRequestSchema = z
  .strictObject({
    fullName: fullNameSchema.optional(),
    phone: phoneE164Schema.optional(),
  })
  .refine(
    ({ fullName, phone }) => fullName !== undefined || phone !== undefined,
    {
      error: "Provide a full name or a phone",
    },
  );

export const restrictionSchema = z.strictObject({
  id: uuidSchema,
  kind: restrictionKindSchema,
  reason: z.string(),
  appliedByMembershipId: uuidSchema,
  effectiveFrom: instantSchema,
  effectiveTo: instantSchema.nullable(),
  removedByMembershipId: uuidSchema.nullable(),
  removalReason: z.string().nullable(),
});

export const restrictionListSchema = z.strictObject({
  items: z.array(restrictionSchema),
});

export const applyRestrictionRequestSchema = z.strictObject({
  kind: restrictionKindSchema,
  reason: reasonSchema,
});

export const removeRestrictionRequestSchema = z.strictObject({
  reason: reasonSchema,
});

export type CustomerListQuery = z.infer<typeof customerListQuerySchema>;
export type RestrictionKind = z.infer<typeof restrictionKindSchema>;
export type CustomerIndicators = z.infer<typeof customerIndicatorsSchema>;
export type CustomerSummary = z.infer<typeof customerSummarySchema>;
export type CustomerDetail = z.infer<typeof customerDetailSchema>;
export type CustomerPage = z.infer<typeof customerPageSchema>;
export type CreateCustomerRequest = z.infer<typeof createCustomerRequestSchema>;
export type UpdateCustomerRequest = z.infer<typeof updateCustomerRequestSchema>;
export type Restriction = z.infer<typeof restrictionSchema>;
export type RestrictionList = z.infer<typeof restrictionListSchema>;
export type ApplyRestrictionRequest = z.infer<
  typeof applyRestrictionRequestSchema
>;
export type RemoveRestrictionRequest = z.infer<
  typeof removeRestrictionRequestSchema
>;
