import { Suspense } from "react";
import { notFound } from "next/navigation";
import { SectionHeader } from "@/components/section-header";
import { ApiHttpError } from "@/lib/api/http-client";
import { getStaffAccess, staffMockEnabled } from "@/lib/api/mock-staff-access";
import { updateStaffAccess } from "./staff-actions";
import {
  DeactivateMembershipForm,
  MembershipRoleForm,
  RoleNameForm,
  RolePermissionsForm,
} from "./staff-forms";

type Props = PageProps<"/crm/[tenantId]/settings/staff">;
const panel = "space-y-4 rounded-xl border border-border bg-surface p-4 sm:p-6";
const item = "space-y-2 rounded-md border border-border bg-background p-3";

export default function StaffPage({ params }: Props) {
  if (!staffMockEnabled()) notFound();
  return (
    <>
      <SectionHeader title="Roles, permisos y membresías" />
      <Suspense
        fallback={
          <p role="status" className="text-muted">
            Cargando roles y membresías…
          </p>
        }
      >
        <StaffDetails params={params} />
      </Suspense>
    </>
  );
}

async function StaffDetails({ params }: Pick<Props, "params">) {
  const { tenantId } = await params;
  let data;
  try {
    data = await getStaffAccess(tenantId);
  } catch (error) {
    const status = error instanceof ApiHttpError ? error.status : undefined;
    if (status === 401 || status === 403) {
      return (
        <p role="alert">Solo un Admin puede administrar roles y membresías.</p>
      );
    }
    if (status === 404)
      return (
        <p role="alert">
          No encontramos los datos de personal de este negocio.
        </p>
      );
    return (
      <form method="get" className="space-y-3">
        <p role="alert">No pudimos cargar los roles y membresías.</p>
        <button
          type="submit"
          className="min-h-11 rounded-md border border-border px-3 text-sm font-medium"
        >
          Reintentar
        </button>
      </form>
    );
  }

  const { roles, permissions, memberships } = data;
  const rolesById = new Map(roles.map((role) => [role.id, role]));
  const activeAdmins = memberships.filter(
    (member) =>
      member.status === "ACTIVE" &&
      rolesById.get(member.roleId)?.systemKey === "ADMIN",
  );
  const lastAdmin = activeAdmins.length === 1 ? activeAdmins[0].id : undefined;

  return (
    <>
      <section aria-labelledby="staff-roles" className={panel}>
        <h2 id="staff-roles" className="text-lg font-semibold">
          Roles
        </h2>
        <RoleNameForm
          action={updateStaffAccess.bind(null, tenantId, "createRole", "")}
        />
        <div className="grid gap-3">
          {roles.map((role) => {
            const protectedRole =
              role.systemKey === "ADMIN" || role.isProtected;
            const assigned = permissions.filter(({ key }) =>
              role.permissions.includes(key),
            );
            return (
              <section
                key={role.id}
                aria-labelledby={`role-${role.id}`}
                className={item}
              >
                <h3
                  id={`role-${role.id}`}
                  className="wrap-anywhere font-semibold"
                >
                  {role.name}
                </h3>
                {protectedRole && (
                  <p className="text-sm font-medium">
                    Rol de sistema protegido
                  </p>
                )}
                {assigned.length ? (
                  <ul
                    aria-label="Permisos asignados"
                    className="flex flex-wrap gap-2"
                  >
                    {assigned.map((permission) => (
                      <li
                        key={permission.key}
                        className="rounded-md border border-border px-2 py-1 text-xs"
                      >
                        {permission.label}
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="text-sm text-muted">Sin permisos asignados.</p>
                )}
                {!protectedRole && (
                  <details className="border-t border-border pt-2">
                    <summary className="cursor-pointer py-1 text-sm font-medium">
                      Editar rol
                    </summary>
                    <div className="mt-2 grid gap-4">
                      <RoleNameForm
                        initialName={role.name}
                        action={updateStaffAccess.bind(
                          null,
                          tenantId,
                          "renameRole",
                          role.id,
                        )}
                      />
                      <RolePermissionsForm
                        catalog={permissions}
                        initialPermissions={role.permissions}
                        action={updateStaffAccess.bind(
                          null,
                          tenantId,
                          "savePermissions",
                          role.id,
                        )}
                      />
                    </div>
                  </details>
                )}
              </section>
            );
          })}
        </div>
      </section>

      <section aria-labelledby="staff-memberships" className={panel}>
        <h2 id="staff-memberships" className="text-lg font-semibold">
          Membresías
        </h2>
        {memberships.length === 0 && (
          <p className="text-sm text-muted">No hay membresías para mostrar.</p>
        )}
        <div className="grid gap-3">
          {memberships.map((member) => {
            const active = member.status === "ACTIVE";
            const protectedMember = member.id === lastAdmin;
            return (
              <section
                key={member.id}
                aria-labelledby={`member-${member.id}`}
                className={item}
              >
                <h3
                  id={`member-${member.id}`}
                  className="wrap-anywhere font-semibold"
                >
                  {member.displayName}
                </h3>
                <p className="wrap-anywhere text-sm text-muted">
                  {rolesById.get(member.roleId)?.name ?? "Rol no disponible"} ·{" "}
                  {active ? "Activa" : "Desactivada"}
                </p>
                {protectedMember && (
                  <p className="text-sm font-medium">Último Admin activo</p>
                )}
                {active && !protectedMember && (
                  <details className="border-t border-border pt-2">
                    <summary className="cursor-pointer py-1 text-sm font-medium">
                      Editar membresía
                    </summary>
                    <div className="mt-2 grid gap-4 sm:grid-cols-2">
                      <MembershipRoleForm
                        roleId={member.roleId}
                        roles={roles}
                        action={updateStaffAccess.bind(
                          null,
                          tenantId,
                          "setMemberRole",
                          member.id,
                        )}
                      />
                      <DeactivateMembershipForm
                        action={updateStaffAccess.bind(
                          null,
                          tenantId,
                          "deactivateMember",
                          member.id,
                        )}
                      />
                    </div>
                  </details>
                )}
              </section>
            );
          })}
        </div>
      </section>
    </>
  );
}
