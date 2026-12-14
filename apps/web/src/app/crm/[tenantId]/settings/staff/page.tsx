import { Fragment, Suspense } from "react";
import { notFound } from "next/navigation";
import { PencilSimpleIcon } from "@phosphor-icons/react/dist/ssr/PencilSimple";
import { SectionHeader } from "@/components/section-header";
import { ApiHttpError } from "@/lib/api/http-client";
import { getIdentityStaffAccess } from "@/lib/api/identity-staff-access";
import { getStaffAccess, staffMockEnabled } from "@/lib/api/mock-staff-access";
import { isLegacyUnauthenticatedDemo } from "@/lib/api/session";
import {
  DeactivateMembershipForm,
  MembershipRoleForm,
  RoleNameForm,
  RolePermissionsForm,
  type StaffTarget,
} from "./staff-forms";
import { groupPermissions } from "./permission-groups";

type Props = PageProps<"/crm/[tenantId]/settings/staff">;
const panel = "crm-panel space-y-4";
const item =
  "min-w-0 space-y-3 rounded-xl border border-border bg-background p-4";

export default function StaffPage({ params }: Props) {
  // The explicit CFG-05 mock, or the real API behind the ACC-01 session. The
  // other standalone demos have no session, so they have no staff screen.
  if (!staffMockEnabled() && isLegacyUnauthenticatedDemo()) notFound();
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
    data = staffMockEnabled()
      ? { ...(await getStaffAccess(tenantId)), expectedUserId: null }
      : await getIdentityStaffAccess(tenantId);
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
        <button type="submit" className="crm-button">
          Reintentar
        </button>
      </form>
    );
  }

  const { roles, permissions, memberships, expectedUserId } = data;
  const target = (command: StaffTarget["command"], id = ""): StaffTarget => ({
    tenantId,
    command,
    id,
    expectedUserId,
  });
  const rolesById = new Map(roles.map((role) => [role.id, role]));
  const activeAdmins = memberships.filter(
    (member) =>
      member.status === "ACTIVE" &&
      rolesById.get(member.roleId)?.systemKey === "ADMIN",
  );
  const lastAdmin = activeAdmins.length === 1 ? activeAdmins[0].id : undefined;

  return (
    <Fragment key={expectedUserId ?? "mock"}>
      <section aria-labelledby="staff-roles" className={panel}>
        <h2 id="staff-roles" className="text-lg font-semibold">
          Roles
        </h2>
        <RoleNameForm target={target("createRole")} />
        <div className="grid items-start gap-3 lg:grid-cols-2">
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
                  <dl aria-label="Permisos asignados" className="space-y-2">
                    {groupPermissions(assigned).map(([group, entries]) => (
                      <div key={group} className="space-y-1">
                        <dt className="text-xs font-semibold text-muted">
                          {group}
                        </dt>
                        <dd className="flex flex-wrap gap-2">
                          {entries.map((permission) => (
                            <span
                              key={permission.key}
                              className="wrap-anywhere rounded-md border border-border bg-surface px-2 py-1 text-xs"
                            >
                              {permission.label}
                            </span>
                          ))}
                        </dd>
                      </div>
                    ))}
                  </dl>
                ) : (
                  <p className="text-sm text-muted">Sin permisos asignados.</p>
                )}
                {!protectedRole && (
                  <details className="border-t border-border pt-3">
                    <summary className="crm-button">
                      <PencilSimpleIcon size={18} aria-hidden />
                      Editar rol
                    </summary>
                    <div className="mt-3 space-y-4">
                      <RoleNameForm
                        initialName={role.name}
                        target={target("renameRole", role.id)}
                      />
                      <RolePermissionsForm
                        catalog={permissions}
                        initialPermissions={role.permissions}
                        target={target("savePermissions", role.id)}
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
        <div className="grid items-start gap-3 lg:grid-cols-2">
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
                  <details className="border-t border-border pt-3">
                    <summary className="crm-button">
                      <PencilSimpleIcon size={18} aria-hidden />
                      Editar membresía
                    </summary>
                    <div className="mt-3 space-y-4">
                      <MembershipRoleForm
                        roleId={member.roleId}
                        roles={roles}
                        target={target("setMemberRole", member.id)}
                      />
                      <DeactivateMembershipForm
                        target={target("deactivateMember", member.id)}
                      />
                    </div>
                  </details>
                )}
              </section>
            );
          })}
        </div>
      </section>
    </Fragment>
  );
}
