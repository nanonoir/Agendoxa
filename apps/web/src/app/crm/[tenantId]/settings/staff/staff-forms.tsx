"use client";

import { useRouter } from "next/navigation";
import {
  createContext,
  startTransition,
  useActionState,
  useContext,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { CrmAlert, FieldError, fieldProps } from "@/components/crm-alert";
import {
  useFormValidation,
  type FieldErrors,
} from "@/components/use-form-validation";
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
import { CrmSelect } from "../../CrmSelect";
import { ConfirmDialog } from "../../ConfirmDialog";
import { groupPermissions } from "./permission-groups";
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

// The field errors of the StaffForm a field sits in.
const ErrorsContext = createContext<FieldErrors>({});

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
  tone = "primary",
}: {
  target: StaffTarget;
  submitLabel: string;
  children?: ReactNode;
  onSuccess?: () => void;
  tone?: "primary" | "danger";
}) {
  const router = useRouter();
  const { errors, validate, clear } = useFormValidation();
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
  return (
    <form
      action={submit}
      // Submitting by hand skips React's automatic form reset, which would push
      // the select's initial value back over the draft.
      onSubmit={(event) => {
        event.preventDefault();
        if (!validate(event.currentTarget)) return;
        const data = new FormData(event.currentTarget);
        startTransition(() => submit(data));
      }}
      onInput={clear}
      noValidate
      className="space-y-2"
    >
      <fieldset disabled={pending} className="min-w-0 space-y-3">
        <ErrorsContext value={errors}>{children}</ErrorsContext>
        {tone === "danger" && !pending ? (
          <ConfirmDialog
            danger
            trigger={submitLabel}
            title="¿Desactivar esta membresía?"
            description="La persona perderá el acceso a este negocio."
            confirm="Sí, desactivar"
            onConfirm={() => startTransition(() => submit(new FormData()))}
          />
        ) : (
          <button type="submit" className={`crm-button ${tone}`}>
            {pending ? "Guardando…" : submitLabel}
          </button>
        )}
      </fieldset>
      {result && (
        <CrmAlert variant={result.kind === "ok" ? "success" : "error"}>
          <p>{result.message}</p>
        </CrmAlert>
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
      <RoleNameField
        label={creating ? "Nombre del nuevo rol" : "Nombre del rol"}
        id={`role-name-${target.id || "new"}`}
        value={name}
        onChange={setName}
      />
    </StaffForm>
  );
}

function RoleNameField({
  label,
  id,
  value,
  onChange,
}: {
  label: string;
  id: string;
  value: string;
  onChange: (value: string) => void;
}) {
  const error = useContext(ErrorsContext).name;
  return (
    <div className="grid gap-1 text-sm">
      <label htmlFor={id}>{label}</label>
      <input
        id={id}
        name="name"
        value={value}
        onChange={(event) => onChange(event.target.value)}
        required
        data-required-message={`Ingresá un nombre de hasta ${roleNameLimit} caracteres.`}
        maxLength={roleNameLimit}
        className="crm-field"
        {...fieldProps(id, error)}
      />
      <FieldError forId={id}>{error}</FieldError>
    </div>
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
      <fieldset className="min-w-0 space-y-3">
        <legend className="mb-2 text-sm font-medium">Permisos del rol</legend>
        {groupPermissions(catalog).map(([group, permissions]) => (
          <fieldset
            key={group}
            className="min-w-0 rounded-[10px] border border-border px-3 pb-2"
          >
            <legend className="px-1 text-xs font-semibold text-muted">
              {group}
            </legend>
            <div className="grid gap-x-3 sm:grid-cols-2">
              {permissions.map((permission) => (
                <label
                  key={permission.key}
                  className="flex min-h-11 cursor-pointer items-center gap-3 text-sm"
                >
                  <input
                    type="checkbox"
                    name="permissions"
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
                  <span className="wrap-anywhere min-w-0">
                    {permission.label}
                  </span>
                </label>
              ))}
            </div>
          </fieldset>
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
      <div className="grid gap-1 text-sm">
        <span>Rol de la membresía</span>
        <CrmSelect
          name="roleId"
          label="Rol de la membresía"
          value={selected}
          onValueChange={setSelected}
          options={[
            ...(roles.some((role) => role.id === roleId)
              ? []
              : [
                  {
                    value: roleId,
                    label: "Rol actual no disponible",
                    disabled: true,
                  },
                ]),
            ...roles.map((role) => ({ value: role.id, label: role.name })),
          ]}
        />
      </div>
    </StaffForm>
  );
}

export function DeactivateMembershipForm({ target }: { target: StaffTarget }) {
  return (
    <StaffForm
      target={target}
      submitLabel="Desactivar membresía"
      tone="danger"
    />
  );
}
