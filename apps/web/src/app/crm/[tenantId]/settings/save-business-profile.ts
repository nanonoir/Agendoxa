"use server";

import { ApiHttpError } from "@/lib/api/http-client";
import {
  getBusinessProfilePermissions,
  updateBusinessProfile,
  type BusinessProfile,
  type BusinessProfileUpdate,
} from "@/lib/api/mock-business-profile";

export type ProfileSaveResult =
  | { kind: "saved"; profile: BusinessProfile }
  | { kind: "validation"; errors: { name?: string; branding?: string } }
  | { kind: "error"; message: string };

export async function saveBusinessProfile(
  tenantId: string,
  fields: FormData,
): Promise<ProfileSaveResult> {
  try {
    const { canEdit } = await getBusinessProfilePermissions(tenantId);
    if (!canEdit) throw new ApiHttpError(403, undefined);

    const update: BusinessProfileUpdate = {};
    const errors: { name?: string; branding?: string } = {};
    const name = fields.get("name");
    const branding = fields.get("branding");

    if (name !== null) {
      if (typeof name !== "string" || !name.trim()) {
        errors.name = "Ingresá el nombre del negocio.";
      } else if (name.trim().length > 120) {
        errors.name = "El nombre puede tener hasta 120 caracteres.";
      } else {
        update.name = name.trim();
      }
    }
    if (branding !== null) {
      if (typeof branding !== "string" || branding.trim().length > 2000) {
        errors.branding = "La marca puede tener hasta 2000 caracteres.";
      } else {
        update.branding = branding.trim() || null;
      }
    }
    if (errors.name || errors.branding) return { kind: "validation", errors };
    if (update.name === undefined && update.branding === undefined) {
      return { kind: "error", message: "No hay cambios para guardar." };
    }

    const profile = await updateBusinessProfile(tenantId, update);
    return { kind: "saved", profile };
  } catch (error) {
    const status = error instanceof ApiHttpError ? error.status : undefined;
    if (status === 401 || status === 403) {
      return {
        kind: "error",
        message: "No tenés permiso para editar este perfil.",
      };
    }
    if (status === 404) {
      return {
        kind: "error",
        message: "No encontramos el perfil de este negocio.",
      };
    }
    if (status === 400 || status === 422) {
      return {
        kind: "error",
        message: "Revisá los datos ingresados e intentá de nuevo.",
      };
    }
    return {
      kind: "error",
      message: "No pudimos guardar los cambios. Intentá de nuevo.",
    };
  }
}
