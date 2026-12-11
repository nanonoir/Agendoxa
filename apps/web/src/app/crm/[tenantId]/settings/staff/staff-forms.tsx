"use client";

import { useRouter } from "next/navigation";
import { useActionState, useRef, useState, type ReactNode } from "react";
import {
  roleNameLimit,
  type StaffPermission,
  type StaffRole,
} from "@/lib/api/staff-access-contract.mjs";
import {
  buildStaffRequest,
  type StaffCommand,
  type StaffResult,
} from "@/lib/api/staff-request";
import { updateStaffAccess } from "./staff-actions";
import {
  writeStaffFromBrowser,
  type PendingKey,
  type StaffOutcome,
} from "./staff-client";

/**
 * In real mode, the form is bound to the user verified at render time.
 * A null user ID selects the CFG-05 mock server action.
 */
export interface StaffTarget {
  tenantId: string;
  command: StaffCommand;
  id: string;
  expectedUserId: string | null;
}

async function runStaff(
  target: StaffTarget,
  previous: StaffResult | null,
  data: FormData,
  pending: { current: PendingKey | null },
): Promise<StaffOutcome> {
  if (target.expectedUserId === null) {
    return updateStaffAccess(
      target.tenantId,
      target.command,
      target.id,
      previous,
      data,
    );
  }
  const request = buildStaffRequest(target.command, target.id, data);
  if (!request.ok) return { kind: "error", message: request.message };
  return writeStaffFromBrowser(
    target.tenantId,
    target.expectedUserId,
    request,
    pending,
  );
}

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
  target,
  submitLabel,
  children,
  onSuccess,
  secondary = false,
}: {
  target: StaffTarget;
  submitLabel: string;
  children?: ReactNode;
  onSuccess?: () => void;
  secondary?: boolean;
}) {
  const router = useRouter();
  const pendingKey = useRef<PendingKey | null>(null);
  const [result, submit, pending] = useActionState<
    StaffResult | null,
    FormData
  >(async (previous, data) => {
    const next = await runStaff(target, previous, data, pendingKey);
    if (next.kind === "ok") {
      onSuccess?.();
      // The mock's server action revalidates the page itself.
      if (target.expectedUserId !== null) router.refresh();
    }
    if ("signedOut" in next && next.signedOut)
      router.replace("/login?reason=expired");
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
  target,
  initialName,
}: {
  target: StaffTarget;
  initialName?: string;
}) {
  const persistedName = initialName ?? "";
  const [name, setName] = useStaffDraft(persistedName, persistedName);
  const creating = initialName === undefined;
  return (
    <StaffForm
      target={target}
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
  target,
  catalog,
  initialPermissions,
}: {
  target: StaffTarget;
  catalog: StaffPermission[];
  initialPermissions: string[];
}) {
  const permissionsRevision = JSON.stringify([...initialPermissions].sort());
  const [selected, setSelected] = useStaffDraft(
    initialPermissions,
    permissionsRevision,
  );
  return (
    <StaffForm target={target} submitLabel="Guardar permisos">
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
  target,
  roleId,
  roles,
}: {
  target: StaffTarget;
  roleId: string;
  roles: StaffRole[];
}) {
  const [selected, setSelected] = useStaffDraft(roleId, roleId);
  return (
    <StaffForm target={target} submitLabel="Guardar rol">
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

export function DeactivateMembershipForm({ target }: { target: StaffTarget }) {
  return (
    <StaffForm target={target} submitLabel="Desactivar membresía" secondary />
  );
}
