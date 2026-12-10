// Pure rules of the CFG-01 form, shared by its two write paths (the mock
// through a server action, the real API from the browser).

import { SESSION_FORBIDDEN_REASONS } from "@agendoxa/shared";

export type ProfileUpdate = { name?: string; branding?: string | null };
export type ProfileFieldErrors = { name?: string; branding?: string };

export function buildProfileUpdate(
  fields: FormData,
):
  | { ok: true; update: ProfileUpdate }
  | { ok: false; errors: ProfileFieldErrors }
  | { ok: false; empty: true } {
  const update: ProfileUpdate = {};
  const errors: ProfileFieldErrors = {};
  const name = fields.get("name");
  const branding = fields.get("branding");

  if (name !== null) {
    if (typeof name !== "string" || !name.trim()) {
      errors.name = "Ingresá el nombre del negocio.";
    } else if (name.trim().length > 120) {
      errors.name = "El nombre puede tener hasta 120 caracteres.";
    } else if (name.includes("\u0000")) {
      errors.name = "El nombre contiene caracteres no válidos.";
    } else {
      update.name = name.trim();
    }
  }
  if (branding !== null) {
    if (typeof branding !== "string" || branding.trim().length > 2000) {
      errors.branding = "La marca puede tener hasta 2000 caracteres.";
    } else if (branding.includes("\u0000")) {
      errors.branding = "La marca contiene caracteres no válidos.";
    } else {
      update.branding = branding.trim() || null;
    }
  }
  if (errors.name || errors.branding) return { ok: false, errors };
  if (update.name === undefined && update.branding === undefined) {
    return { ok: false, empty: true };
  }
  return { ok: true, update };
}

export function profileErrorMessage(status: number, reason?: string): string {
  // These 403s are the transport (Origin or CSRF), not a missing permission.
  if (
    status === 403 &&
    (reason === SESSION_FORBIDDEN_REASONS.originNotAllowed ||
      reason === SESSION_FORBIDDEN_REASONS.csrfTokenInvalid)
  ) {
    return "No pudimos validar la solicitud. Recargá la página e intentá de nuevo.";
  }
  if (status === 401 || status === 403) {
    return "No tenés permiso para editar este perfil.";
  }
  if (status === 404) return "No encontramos el perfil de este negocio.";
  if (status === 400 || status === 422) {
    return "Revisá los datos ingresados e intentá de nuevo.";
  }
  return "No pudimos guardar los cambios. Intentá de nuevo.";
}
