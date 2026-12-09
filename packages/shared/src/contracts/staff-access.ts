import { z } from "zod";
import { idempotencyKeySchema, uuidSchema } from "./common.js";

// Contratos portables de acceso del equipo (CON-02 §7.1/§11.2, IAM-04). Son
// compatibles con el mock de CFG-05 (`staff-access-contract.mjs`). No hay
// endpoint de alta o invitación: las membresías las crea el operador. El
// contexto propio (`GET /tenants/{tenantId}/me`) reutiliza
// `tenantContextViewSchema` de `session.ts`.

export const ROLE_NAME_MAX_LENGTH = 120;

/** `403` cuando quien llama no es Admin. */
export const STAFF_ACCESS_FORBIDDEN_REASONS = {
  adminOnly: "admin_only",
} as const;

/** `409` de las mutaciones de roles y membresías. */
export const STAFF_ACCESS_CONFLICT_REASONS = {
  protectedRole: "protected_role",
  roleNameTaken: "role_name_taken",
  membershipInactive: "membership_inactive",
  lastActiveAdmin: "last_active_admin",
} as const;

/** Un nombre sin espacios sobrantes; la unicidad por negocio la decide el API. */
export const roleNameSchema = z
  .string()
  .trim()
  .min(1)
  .max(ROLE_NAME_MAX_LENGTH);

const permissionKeySchema = z.string().min(1);

/** Claves sin repetir; que existan en el catálogo lo decide el API. */
export const permissionKeyListSchema = z
  .array(permissionKeySchema)
  .refine((keys) => new Set(keys).size === keys.length, {
    error: "Permission keys must not repeat",
  });

export const staffPermissionSchema = z.strictObject({
  key: permissionKeySchema,
  label: z.string(),
});

export const staffPermissionListSchema = z.strictObject({
  items: z.array(staffPermissionSchema),
});

export const staffRoleSchema = z.strictObject({
  id: uuidSchema,
  name: z.string(),
  systemKey: z.enum(["ADMIN", "STAFF"]).nullable(),
  isProtected: z.boolean(),
  permissions: permissionKeyListSchema,
});

export const staffRoleListSchema = z.strictObject({
  items: z.array(staffRoleSchema),
});

/** `POST /roles`, con `Idempotency-Key`. */
export const createStaffRoleRequestSchema = z.strictObject({
  name: roleNameSchema,
});

/** `PATCH /roles/{roleId}`. */
export const updateStaffRoleRequestSchema = z.strictObject({
  name: roleNameSchema,
});

/** `PUT /roles/{roleId}/permissions`: reemplaza el conjunto completo. */
export const replaceStaffRolePermissionsRequestSchema = z.strictObject({
  permissions: permissionKeyListSchema,
});

export const staffMembershipStatusSchema = z.enum(["ACTIVE", "DEACTIVATED"]);

export const staffMembershipSchema = z.strictObject({
  id: uuidSchema,
  displayName: z.string(),
  roleId: uuidSchema,
  status: staffMembershipStatusSchema,
});

export const staffMembershipListSchema = z.strictObject({
  items: z.array(staffMembershipSchema),
});

/**
 * `PATCH /memberships/{membershipId}`: exactamente una de las dos formas. No
 * hay reactivación, alta ni baja física.
 */
export const updateStaffMembershipRequestSchema = z.union([
  z.strictObject({ roleId: uuidSchema }),
  z.strictObject({ status: z.literal("DEACTIVATED") }),
]);

/** Encabezado del `POST /roles`; la misma gramática que el resto de los POST. */
export const staffRoleIdempotencyKeySchema = idempotencyKeySchema;

export type StaffPermission = z.infer<typeof staffPermissionSchema>;
export type StaffPermissionList = z.infer<typeof staffPermissionListSchema>;
export type StaffRole = z.infer<typeof staffRoleSchema>;
export type StaffRoleList = z.infer<typeof staffRoleListSchema>;
export type CreateStaffRoleRequest = z.infer<
  typeof createStaffRoleRequestSchema
>;
export type UpdateStaffRoleRequest = z.infer<
  typeof updateStaffRoleRequestSchema
>;
export type ReplaceStaffRolePermissionsRequest = z.infer<
  typeof replaceStaffRolePermissionsRequestSchema
>;
export type StaffMembership = z.infer<typeof staffMembershipSchema>;
export type StaffMembershipList = z.infer<typeof staffMembershipListSchema>;
export type UpdateStaffMembershipRequest = z.infer<
  typeof updateStaffMembershipRequestSchema
>;
