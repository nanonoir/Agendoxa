import { z } from "zod";
import { instantSchema, uuidSchema } from "./common.js";

// Contratos HTTP portables para los avisos internos del CRM (NOT-01 #117,
// ADR-0003, UC-03 BR-NOT-12 / INV-NOT-09, CON-03 §4.4, API-DM-27).
//
// Proyectan únicamente operaciones automáticas confirmadas de reservas
// (`CREATE` por confirmación — nunca `HOLD` —, `CANCEL` y `RESCHEDULE`).
// Sin teléfono, conexión, proveedor, estado `UNKNOWN` ni estado de lectura.

export const AUTOMATIC_BOOKING_OPERATIONS = [
  "CREATE",
  "CANCEL",
  "RESCHEDULE",
] as const;

export const automaticBookingOperationSchema = z.enum(
  AUTOMATIC_BOOKING_OPERATIONS,
);

export const INTERNAL_NOTICE_PAGE_DEFAULT_LIMIT = 25;
export const INTERNAL_NOTICE_PAGE_MAX_LIMIT = 100;

export const internalNoticeSchema = z.strictObject({
  id: uuidSchema,
  operationId: uuidSchema,
  bookingId: uuidSchema,
  operation: automaticBookingOperationSchema,
  confirmedAt: instantSchema,
  recordedAt: instantSchema,
});

export const internalNoticePageSchema = z.strictObject({
  items: z.array(internalNoticeSchema),
  nextCursor: z.string().min(1).nullable(),
});

const limitQuerySchema = z.preprocess(
  (value) => (value === undefined || value === "" ? undefined : Number(value)),
  z
    .int()
    .min(1)
    .max(INTERNAL_NOTICE_PAGE_MAX_LIMIT)
    .default(INTERNAL_NOTICE_PAGE_DEFAULT_LIMIT),
);

export const internalNoticeListQuerySchema = z.strictObject({
  limit: limitQuerySchema,
  cursor: z.string().min(1).max(256).optional(),
  operation: automaticBookingOperationSchema.optional(),
  bookingId: uuidSchema.optional(),
});

export type AutomaticBookingOperation = z.infer<
  typeof automaticBookingOperationSchema
>;
export type InternalNotice = z.infer<typeof internalNoticeSchema>;
export type InternalNoticePage = z.infer<typeof internalNoticePageSchema>;
export type InternalNoticeListQuery = z.infer<
  typeof internalNoticeListQuerySchema
>;
