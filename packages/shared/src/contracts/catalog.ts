import { z } from "zod";
import { instantSchema, moneySchema, uuidSchema } from "./common.js";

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
