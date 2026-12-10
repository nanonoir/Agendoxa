import { uuidSchema } from "@agendoxa/shared";
import {
  isPermissionList,
  isRoleName,
  roleNameLimit,
} from "./staff-access-contract.mjs";

// Pure rules of the staff screen, shared by its two write paths (the CFG-05
// mock through a server action, the real API from the browser) so that both
// validate the same form and explain the same problem the same way.

export type StaffCommand =
  | "createRole"
  | "renameRole"
  | "savePermissions"
  | "setMemberRole"
  | "deactivateMember";
export type StaffResult = { kind: "ok" | "error"; message: string };

export type StaffRequest =
  | {
      ok: true;
      path: string;
      method: "POST" | "PUT" | "PATCH";
      body: object;
      success: string;
    }
  | { ok: false; message: string };

const invalid = (message: string): StaffRequest => ({ ok: false, message });

/** The write a form asks for, relative to `/tenants/{tenantId}`. */
export function buildStaffRequest(
  command: StaffCommand,
  id: string,
  form: FormData,
): StaffRequest {
  if (command !== "createRole" && !uuidSchema.safeParse(id).success) {
    return invalid("Elegí un rol o una membresía válida.");
  }
  switch (command) {
    case "createRole":
    case "renameRole": {
      const name = form.get("name");
      if (!isRoleName(name))
        return invalid(
          `Ingresá un nombre de hasta ${roleNameLimit} caracteres.`,
        );
      const creating = command === "createRole";
      return {
        ok: true,
        path: creating ? "/roles" : `/roles/${id}`,
        method: creating ? "POST" : "PATCH",
        body: { name: name.trim() },
        success: creating ? "Rol creado." : "Nombre del rol guardado.",
      };
    }
    case "savePermissions": {
      const permissions = form.getAll("permissions");
      if (!isPermissionList(permissions))
        return invalid("Revisá los permisos seleccionados.");
      return {
        ok: true,
        path: `/roles/${id}/permissions`,
        method: "PUT",
        body: { permissions },
        success: "Permisos guardados.",
      };
    }
    case "setMemberRole": {
      const roleId = uuidSchema.safeParse(form.get("roleId"));
      if (!roleId.success) return invalid("Elegí un rol válido.");
      return {
        ok: true,
        path: `/memberships/${id}`,
        method: "PATCH",
        body: { roleId: roleId.data },
        success: "Rol de la membresía actualizado.",
      };
    }
    case "deactivateMember":
      return {
        ok: true,
        path: `/memberships/${id}`,
        method: "PATCH",
        body: { status: "DEACTIVATED" },
        success: "Membresía desactivada.",
      };
  }
}

/** The stable `reason` of a refusal decides the text; the status is the fallback. */
export function staffErrorMessage(status: number, reason?: string): string {
  // A 403 that is not `admin_only` is the transport (Origin or CSRF), not a role.
  if (status === 403 && reason && reason !== "admin_only")
    return "No pudimos validar la solicitud. Recargá la página e intentá de nuevo.";
  if (status === 401 || status === 403)
    return "Solo un Admin puede administrar roles y membresías.";
  if (status === 404) return "El rol o la membresía ya no está disponible.";
  if (status === 400) return "Revisá los datos ingresados e intentá de nuevo.";
  if (reason === "last_active_admin")
    return "El último Admin activo debe conservar su rol y su membresía.";
  if (reason === "protected_role")
    return "El rol Admin de sistema está protegido.";
  if (reason === "role_name_taken") return "Ya existe un rol con ese nombre.";
  if (reason === "membership_inactive")
    return "Esta membresía ya está desactivada.";
  if (status === 409)
    return "Los datos cambiaron. Recargá la pantalla y volvé a intentar.";
  return "No pudimos guardar los cambios. Intentá de nuevo.";
}
