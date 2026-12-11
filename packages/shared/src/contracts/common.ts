import { z } from "zod";

// Representaciones comunes de CON-02 (API-DM-04). Se agregan a medida que un
// endpoint implementado las necesita.

export function boundedText(min: number, max: number) {
  return z.string().refine(
    (value) => {
      const length = Array.from(value).length;
      return length >= min && length <= max;
    },
    { error: "Must contain between " + min + " and " + max + " characters" },
  );
}

export const uuidSchema = z.uuid();

// Instante UTC RFC 3339 con precisión de hasta milisegundos (schema `Instant`).
export const instantSchema = z.iso
  .datetime()
  .regex(/:[0-9]{2}(?:\.[0-9]{1,3})?Z$/);

// Fecha calendario `YYYY-MM-DD` en la zona horaria del tenant (schema
// `LocalDate`), para los rangos de agenda y turnos.
export const localDateSchema = z.iso.date();

export const idempotencyKeySchema = z
  .string()
  .min(16)
  .max(128)
  .regex(/^[A-Za-z0-9_-]+$/);

export const phoneE164Schema = z.string().regex(/^\+[1-9][0-9]{1,14}$/);

// Decimal exacto, no negativo, con dos decimales; nunca un número JSON.
export const moneySchema = z
  .string()
  .regex(
    /^(0|[1-9][0-9]{0,9})\.[0-9]{2}$/,
    "Must be a decimal string with two places, such as 8000.00",
  );

// Selecciona un negocio para mostrarlo; nunca autoriza (TEN-DM-07).
export const slugSchema = z
  .string()
  .max(63)
  .regex(
    /^[a-z0-9]+(-[a-z0-9]+)*$/,
    "Must be lowercase letters and digits separated by single hyphens",
  );

export type Uuid = z.infer<typeof uuidSchema>;
export type LocalDate = z.infer<typeof localDateSchema>;
export type Money = z.infer<typeof moneySchema>;
export type Slug = z.infer<typeof slugSchema>;
