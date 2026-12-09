import { z } from "zod";
import { slugSchema } from "./common.js";
// Los enlaces de WhatsApp tienen una sola definicion, la de MSG-04.
import { publicWhatsappLinkSchema } from "./messaging.js";

// Perfil publico del negocio por slug (CON-02 A7.2, `getPublicBusiness`,
// MSG-01 API-DM-27). Estrictos como `additionalProperties: false` del OpenAPI;
// en los enlaces de WhatsApp las claves ajenas se descartan.
// El slug solo selecciona que mostrar; nunca autoriza. Sin ids de conexion,
// sesion ni secretos; sin disponibilidad ni ocupacion.

export const weekdaySchema = z.enum([
  "MONDAY",
  "TUESDAY",
  "WEDNESDAY",
  "THURSDAY",
  "FRIDAY",
  "SATURDAY",
  "SUNDAY",
]);

export const localTimeSchema = z
  .string()
  .regex(/^([01][0-9]|2[0-3]):[0-5][0-9]$/);

// Cierre de dia: `24:00` es la medianoche local siguiente (semantica CAT-02);
// nunca es un inicio valido.
export const localEndTimeSchema = z
  .string()
  .regex(/^(([01][0-9]|2[0-3]):[0-5][0-9]|24:00)$/);

export const weeklyHoursSchema = z.strictObject({
  weekday: weekdaySchema,
  startTime: localTimeSchema,
  endTime: localEndTimeSchema,
});

// Se muestra como enlace: solo https.
export const publicLocationSchema = z.strictObject({
  address: z.string().min(1).max(300),
  mapsUrl: z
    .string()
    .max(500)
    .regex(/^https:\/\//)
    .refine((value) => URL.canParse(value), "Must be a valid URL")
    .nullable(),
});

export const publicBusinessProfileSchema = z.strictObject({
  name: z.string(),
  slug: slugSchema,
  timezone: z.string(),
  branding: z.string().nullable(),
  location: publicLocationSchema.nullable(),
  whatsappLinks: z.array(publicWhatsappLinkSchema),
  regularHours: z.array(weeklyHoursSchema),
});

export type Weekday = z.infer<typeof weekdaySchema>;
export type WeeklyHours = z.infer<typeof weeklyHoursSchema>;
export type PublicLocation = z.infer<typeof publicLocationSchema>;
export type PublicBusinessProfile = z.infer<typeof publicBusinessProfileSchema>;
