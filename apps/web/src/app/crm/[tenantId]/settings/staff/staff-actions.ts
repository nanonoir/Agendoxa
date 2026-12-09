"use server";

import { problemSchema, uuidSchema } from "@agendoxa/shared";
import { revalidatePath } from "next/cache";
import { ApiHttpError } from "@/lib/api/http-client";
import {
  requireStaffAdmin,
  writeStaffAccess,
} from "@/lib/api/mock-staff-access";
import {
  isPermissionList,
  isRoleName,
  roleNameLimit,
} from "@/lib/api/staff-access-contract.mjs";

type StaffCommand =
  | "createRole"
  | "renameRole"
  | "savePermissions"
  | "setMemberRole"
  | "deactivateMember";
export type StaffResult = { kind: "ok" | "error"; message: string };
export type StaffAction = (
  previous: StaffResult | null,
  form: FormData,
) => Promise<StaffResult>;

function failure(message: string): StaffResult {
  return { kind: "error", message };
}

function writeError(error: unknown) {
  if (error instanceof ApiHttpError) {
    const problem = problemSchema.safeParse(error.body);
    const reason = problem.success ? problem.data.reason : undefined;
    if (error.status === 401 || error.status === 403)
      return failure("Solo un Admin puede administrar roles y membresías.");
    if (error.status === 404)
      return failure("El rol o la membresía ya no está disponible.");
    if (error.status === 400)
      return failure("Revisá los datos ingresados e intentá de nuevo.");
    if (reason === "last_active_admin")
      return failure(
        "El último Admin activo debe conservar su rol y su membresía.",
      );
    if (reason === "protected_role")
      return failure("El rol Admin de sistema está protegido.");
    if (reason === "role_name_taken")
      return failure("Ya existe un rol con ese nombre.");
    if (reason === "membership_inactive")
      return failure("Esta membresía ya está desactivada.");
    if (error.status === 409)
      return failure(
        "Los datos cambiaron. Recargá la pantalla y volvé a intentar.",
      );
  }
  return failure("No pudimos guardar los cambios. Intentá de nuevo.");
}

async function runStaffChange(
  tenantId: string,
  command: StaffCommand,
  id: string,
  form: FormData,
): Promise<StaffResult> {
  if (command !== "createRole" && !uuidSchema.safeParse(id).success) {
    return failure("Elegí un rol o una membresía válida.");
  }
  switch (command) {
    case "createRole":
    case "renameRole": {
      const name = form.get("name");
      if (!isRoleName(name))
        return failure(
          `Ingresá un nombre de hasta ${roleNameLimit} caracteres.`,
        );
      const creating = command === "createRole";
      await writeStaffAccess(
        tenantId,
        creating ? "/roles" : `/roles/${id}`,
        creating ? "POST" : "PATCH",
        { name: name.trim() },
      );
      return {
        kind: "ok",
        message: creating ? "Rol creado." : "Nombre del rol guardado.",
      };
    }
    case "savePermissions": {
      const permissions = form.getAll("permissions");
      if (!isPermissionList(permissions))
        return failure("Revisá los permisos seleccionados.");
      await writeStaffAccess(tenantId, `/roles/${id}/permissions`, "PUT", {
        permissions,
      });
      return { kind: "ok", message: "Permisos guardados." };
    }
    case "setMemberRole": {
      const roleId = uuidSchema.safeParse(form.get("roleId"));
      if (!roleId.success) return failure("Elegí un rol válido.");
      await writeStaffAccess(tenantId, `/memberships/${id}`, "PATCH", {
        roleId: roleId.data,
      });
      return { kind: "ok", message: "Rol de la membresía actualizado." };
    }
    case "deactivateMember":
      await writeStaffAccess(tenantId, `/memberships/${id}`, "PATCH", {
        status: "DEACTIVATED",
      });
      return { kind: "ok", message: "Membresía desactivada." };
  }
}

export async function updateStaffAccess(
  tenantId: string,
  command: StaffCommand,
  id: string,
  _previous: StaffResult | null,
  form: FormData,
) {
  try {
    await requireStaffAdmin(tenantId);
    const result = await runStaffChange(tenantId, command, id, form);
    if (result.kind === "ok") revalidatePath(`/crm/${tenantId}/settings/staff`);
    return result;
  } catch (error) {
    return writeError(error);
  }
}
