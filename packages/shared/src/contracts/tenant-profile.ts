import { z } from "zod";
import { slugSchema, uuidSchema } from "./common.js";

// Perfil privado del negocio (CON-02 A7.2, IAM-05): `GET/PATCH
// /tenants/{tenantId}`. Estrictos como `additionalProperties: false` del
// OpenAPI. Solo nombre y branding son editables; zona horaria, moneda y slug
// los define la instancia. No es la proyeccion publica por slug.

export const TENANT_NAME_MAX_LENGTH = 120;
export const TENANT_BRANDING_MAX_LENGTH = 2000;

const noNul = (value: string) => !value.includes("\u0000");

export const tenantNameSchema = z
  .string()
  .trim()
  .min(1)
  .max(TENANT_NAME_MAX_LENGTH)
  .refine(noNul, "Must not contain a NUL character");

export const tenantBrandingSchema = z
  .string()
  .max(TENANT_BRANDING_MAX_LENGTH)
  .refine(noNul, "Must not contain a NUL character");

export const tenantProfileSchema = z.strictObject({
  id: uuidSchema,
  name: z.string(),
  slug: slugSchema,
  timezone: z.string().min(1),
  currency: z.string().regex(/^[A-Z]{3}$/),
  branding: z.string().nullable(),
});

export const updateTenantProfileRequestSchema = z
  .strictObject({
    name: tenantNameSchema.optional(),
    branding: tenantBrandingSchema.nullable().optional(),
  })
  .refine(
    (patch) => patch.name !== undefined || patch.branding !== undefined,
    "At least one of name or branding is required",
  );

export type TenantProfile = z.infer<typeof tenantProfileSchema>;
export type UpdateTenantProfileRequest = z.infer<
  typeof updateTenantProfileRequestSchema
>;
