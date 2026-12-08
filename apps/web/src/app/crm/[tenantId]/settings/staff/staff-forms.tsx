"use client";

import { useActionState, useState, type ReactNode } from "react";
import {
  roleNameLimit,
  type StaffPermission,
  type StaffRole,
} from "@/lib/api/staff-access-contract.mjs";
import type { StaffAction, StaffResult } from "./staff-actions";

const control =
  "min-h-11 w-full min-w-0 rounded-md border border-border bg-background px-3 text-sm";

function useStaffDraft<T>(persistedValue: T, revision: string) {
  const [baseRevision, setBaseRevision] = useState(revision);
  const [draft, setDraft] = useState(() => persistedValue);

  // Revalidation may update other records while this form has an unsaved draft.
  if (revision !== baseRevision) {
    setBaseRevision(revision);
    setDraft(() => persistedValue);
  }

  return [draft, setDraft] as const;
}

function StaffForm({
  action,
  submitLabel,
  children,
  onSuccess,
  secondary = false,
}: {
  action: StaffAction;
  submitLabel: string;
  children?: ReactNode;
  onSuccess?: () => void;
  secondary?: boolean;
}) {
  const [result, submit, pending] = useActionState<
    StaffResult | null,
    FormData
  >(async (previous, data) => {
    const next = await action(previous, data);
    if (next.kind === "ok") onSuccess?.();
    return next;
  }, null);
  const button = secondary
    ? "border border-border bg-background"
    : "bg-accent text-background";
  return (
    <form action={submit} className="space-y-2">
      <fieldset disabled={pending} className="space-y-2">
        {children}
        <button
          type="submit"
          className={`${button} min-h-11 rounded-md px-3 text-sm font-medium disabled:opacity-60`}
        >
          {pending ? "Guardando…" : submitLabel}
        </button>
      </fieldset>
      {result && (
        <p role={result.kind === "ok" ? "status" : "alert"} className="text-sm">
          {result.message}
        </p>
      )}
    </form>
  );
}

export function RoleNameForm({
  action,
  initialName,
}: {
  action: StaffAction;
  initialName?: string;
}) {
  const persistedName = initialName ?? "";
  const [name, setName] = useStaffDraft(persistedName, persistedName);
  const creating = initialName === undefined;
  return (
    <StaffForm
      action={action}
      submitLabel={creating ? "Crear rol" : "Guardar nombre"}
      onSuccess={creating ? () => setName("") : undefined}
    >
      <label className="grid gap-1 text-sm">
        {creating ? "Nombre del nuevo rol" : "Nombre del rol"}
        <input
          name="name"
          value={name}
          onChange={(event) => setName(event.target.value)}
          required
          maxLength={roleNameLimit}
          className={control}
        />
      </label>
    </StaffForm>
  );
}

export function RolePermissionsForm({
  action,
  catalog,
  initialPermissions,
}: {
  action: StaffAction;
  catalog: StaffPermission[];
  initialPermissions: string[];
}) {
  const permissionsRevision = JSON.stringify([...initialPermissions].sort());
  const [selected, setSelected] = useStaffDraft(
    initialPermissions,
    permissionsRevision,
  );
  return (
    <StaffForm action={action} submitLabel="Guardar permisos">
      <fieldset className="grid gap-2 sm:grid-cols-2">
        <legend className="mb-2 text-sm font-medium">Permisos del rol</legend>
        {catalog.map((permission) => (
          <label
            key={permission.key}
            className="flex min-h-8 items-center gap-2 text-sm"
          >
            <input
              type="checkbox"
              name="permissions"
              className="size-4 accent-accent"
              value={permission.key}
              checked={selected.includes(permission.key)}
              onChange={(event) => {
                const checked = event.target.checked;
                setSelected((current) =>
                  checked
                    ? [...current, permission.key]
                    : current.filter((key) => key !== permission.key),
                );
              }}
            />
            {permission.label}
          </label>
        ))}
      </fieldset>
    </StaffForm>
  );
}

export function MembershipRoleForm({
  action,
  roleId,
  roles,
}: {
  action: StaffAction;
  roleId: string;
  roles: StaffRole[];
}) {
  const [selected, setSelected] = useStaffDraft(roleId, roleId);
  return (
    <StaffForm action={action} submitLabel="Guardar rol">
      <label className="grid gap-1 text-sm">
        Rol de la membresía
        <select
          className={control}
          name="roleId"
          value={selected}
          onChange={(event) => setSelected(event.target.value)}
        >
          {!roles.some((role) => role.id === roleId) && (
            <option value={roleId} disabled>
              Rol actual no disponible
            </option>
          )}
          {roles.map((role) => (
            <option key={role.id} value={role.id}>
              {role.name}
            </option>
          ))}
        </select>
      </label>
    </StaffForm>
  );
}

export function DeactivateMembershipForm({ action }: { action: StaffAction }) {
  return (
    <StaffForm action={action} submitLabel="Desactivar membresía" secondary />
  );
}
