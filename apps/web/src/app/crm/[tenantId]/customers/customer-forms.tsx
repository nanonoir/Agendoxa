"use client";

import type { RestrictionKind } from "@agendoxa/shared";
import Link from "next/link";
import { useActionState, useState } from "react";
import type { CustomerAction, CustomerActionResult } from "./customer-actions";

const fieldClass =
  "min-h-11 w-full rounded-md border border-border bg-surface px-3 py-2 text-sm text-foreground";
const primaryButtonClass =
  "press inline-flex min-h-11 items-center justify-center rounded-md bg-accent px-4 text-sm font-semibold text-background disabled:cursor-not-allowed disabled:opacity-60";
const secondaryButtonClass =
  "press inline-flex min-h-11 items-center justify-center rounded-md border border-border bg-background px-4 text-sm font-medium text-foreground hover:border-accent disabled:cursor-not-allowed disabled:opacity-60";

function makeClientIdempotencyKey(prefix: string): string {
  if (typeof crypto !== "undefined" && "randomUUID" in crypto) {
    return `${prefix}-${crypto.randomUUID()}`;
  }
  return `${prefix}-${Date.now()}-${Math.random().toString(16).slice(2, 14)}`;
}

function ActionFeedback({
  state,
  tenantId,
}: {
  state: CustomerActionResult | null;
  tenantId?: string;
}) {
  if (!state) return null;
  const isError = state.kind === "error";
  return (
    <div
      role={isError ? "alert" : "status"}
      className={`rounded-md border px-3 py-2 text-sm ${
        isError
          ? "border-status-no-show/50 bg-status-no-show/10 text-foreground"
          : "border-status-confirmed/50 bg-status-confirmed/10 text-foreground"
      }`}
    >
      <p>{state.message}</p>
      {state.createdCustomerId && tenantId ? (
        <p className="mt-1">
          <Link
            href={`/crm/${tenantId}/customers/${state.createdCustomerId}`}
            className="font-semibold text-accent underline underline-offset-4"
          >
            Abrir ficha del cliente
          </Link>
        </p>
      ) : null}
    </div>
  );
}

export function CreateCustomerForm({
  tenantId,
  action,
}: {
  tenantId: string;
  action: CustomerAction;
}) {
  const [idempotencyKey, setIdempotencyKey] = useState(() =>
    makeClientIdempotencyKey("ope04-create"),
  );
  const [formKey, setFormKey] = useState(0);

  const wrappedAction: CustomerAction = async (previous, formData) => {
    const result = await action(previous, formData);
    if (result.kind === "ok") {
      setIdempotencyKey(makeClientIdempotencyKey("ope04-create"));
      setFormKey((count) => count + 1);
    }
    return result;
  };

  const [state, formAction, pending] = useActionState(wrappedAction, null);

  return (
    <form key={formKey} action={formAction} className="space-y-4">
      <input type="hidden" name="idempotencyKey" value={idempotencyKey} />

      <div className="grid gap-4 sm:grid-cols-2">
        <div className="space-y-1">
          <label
            htmlFor="create-customer-name"
            className="block text-sm font-medium text-foreground"
          >
            Nombre y apellido
          </label>
          <input
            id="create-customer-name"
            name="fullName"
            type="text"
            required
            maxLength={120}
            autoComplete="name"
            placeholder="Ej. María Pérez"
            aria-invalid={state?.fieldErrors?.fullName ? "true" : undefined}
            className={fieldClass}
          />
          {state?.fieldErrors?.fullName ? (
            <p className="text-xs text-status-no-show">
              {state.fieldErrors.fullName}
            </p>
          ) : null}
        </div>

        <div className="space-y-1">
          <label
            htmlFor="create-customer-phone"
            className="block text-sm font-medium text-foreground"
          >
            Teléfono (opcional, E.164)
          </label>
          <input
            id="create-customer-phone"
            name="phone"
            type="tel"
            autoComplete="tel"
            placeholder="+5491122334455"
            aria-invalid={state?.fieldErrors?.phone ? "true" : undefined}
            className={`${fieldClass} font-mono`}
          />
          <p className="text-xs text-muted">
            Sin teléfono el cliente queda registrado, pero no recibirá avisos
            automáticos (BR-CLI-04).
          </p>
          {state?.fieldErrors?.phone ? (
            <p className="text-xs text-status-no-show">
              {state.fieldErrors.phone}
            </p>
          ) : null}
        </div>
      </div>

      <ActionFeedback state={state} tenantId={tenantId} />

      <button type="submit" disabled={pending} className={primaryButtonClass}>
        {pending ? "Guardando…" : "Crear cliente"}
      </button>
    </form>
  );
}

export function UpdateCustomerForm({
  initialFullName,
  initialPhone,
  action,
}: {
  initialFullName: string | null;
  initialPhone: string | null;
  action: CustomerAction;
}) {
  const [state, formAction, pending] = useActionState(action, null);
  const canAddPhone = initialPhone === null;

  return (
    <form action={formAction} className="space-y-4">
      <input
        type="hidden"
        name="canAddPhone"
        value={canAddPhone ? "true" : "false"}
      />

      <div className="grid gap-4 sm:grid-cols-2">
        <div className="space-y-1">
          <label
            htmlFor="edit-customer-name"
            className="block text-sm font-medium text-foreground"
          >
            Nombre y apellido
          </label>
          <input
            id="edit-customer-name"
            name="fullName"
            type="text"
            required
            maxLength={120}
            defaultValue={initialFullName ?? ""}
            placeholder="Ingresá nombre y apellido"
            aria-invalid={state?.fieldErrors?.fullName ? "true" : undefined}
            className={fieldClass}
          />
          {state?.fieldErrors?.fullName ? (
            <p className="text-xs text-status-no-show">
              {state.fieldErrors.fullName}
            </p>
          ) : null}
        </div>

        <div className="space-y-1">
          <label
            htmlFor="edit-customer-phone"
            className="block text-sm font-medium text-foreground"
          >
            {canAddPhone ? "Agregar teléfono (E.164)" : "Teléfono registrado"}
          </label>
          {canAddPhone ? (
            <>
              <input
                id="edit-customer-phone"
                name="phone"
                type="tel"
                placeholder="+5491122334455"
                aria-invalid={state?.fieldErrors?.phone ? "true" : undefined}
                className={`${fieldClass} font-mono`}
              />
              <p className="text-xs text-muted">
                Solo se puede agregar cuando el cliente todavía no tiene
                teléfono asignado.
              </p>
            </>
          ) : (
            <>
              <input
                id="edit-customer-phone"
                type="text"
                value={initialPhone}
                readOnly
                aria-readonly="true"
                className={`${fieldClass} cursor-default bg-background font-mono text-muted`}
              />
              <p className="text-xs text-muted">
                El teléfono ya registrado no puede modificarse desde el CRM.
              </p>
            </>
          )}
          {state?.fieldErrors?.phone ? (
            <p className="text-xs text-status-no-show">
              {state.fieldErrors.phone}
            </p>
          ) : null}
        </div>
      </div>

      <ActionFeedback state={state} />

      <button type="submit" disabled={pending} className={primaryButtonClass}>
        {pending ? "Guardando…" : "Guardar cambios"}
      </button>
    </form>
  );
}

export function ApplyRestrictionForm({
  currentRestriction,
  action,
}: {
  currentRestriction: RestrictionKind | null;
  action: CustomerAction;
}) {
  const [selectedKind, setSelectedKind] = useState<RestrictionKind>(
    currentRestriction === "BLOCKED" ? "FULL_PREPAYMENT" : "BLOCKED",
  );
  const [idempotencyKey, setIdempotencyKey] = useState(() =>
    makeClientIdempotencyKey("ope04-restrict"),
  );
  const [formKey, setFormKey] = useState(0);

  const wrappedAction: CustomerAction = async (previous, formData) => {
    const result = await action(previous, formData);
    if (result.kind === "ok") {
      setIdempotencyKey(makeClientIdempotencyKey("ope04-restrict"));
      setFormKey((count) => count + 1);
    }
    return result;
  };

  const [state, formAction, pending] = useActionState(wrappedAction, null);

  return (
    <form key={formKey} action={formAction} className="space-y-4">
      <input type="hidden" name="idempotencyKey" value={idempotencyKey} />

      <div className="space-y-1">
        <label
          htmlFor="restriction-kind"
          className="block text-sm font-medium text-foreground"
        >
          Tipo de restricción
        </label>
        <select
          id="restriction-kind"
          name="kind"
          value={selectedKind}
          onChange={(event) =>
            setSelectedKind(event.target.value as RestrictionKind)
          }
          className={fieldClass}
        >
          <option value="BLOCKED">
            BLOCKED · Bloquear reservas por WhatsApp
          </option>
          <option value="FULL_PREPAYMENT">
            FULL_PREPAYMENT · Exigir pago total (100%)
          </option>
        </select>
        {state?.fieldErrors?.kind ? (
          <p className="text-xs text-status-no-show">
            {state.fieldErrors.kind}
          </p>
        ) : null}
      </div>

      {/* Rule codes stay in the title, out of the visible text. */}
      <p
        title={
          selectedKind === "BLOCKED" ? "BR-CLI-09" : "BR-SEN-04 · BR-CLI-09"
        }
        className="text-xs text-muted"
      >
        {selectedKind === "BLOCKED"
          ? "Impide nuevas reservas por WhatsApp; desde el CRM se puede dar un turno excepcional tras la advertencia."
          : "Exige el 100% verificado en lugar de la seña habitual, salvo excepción de administración."}
        {currentRestriction
          ? " Aplicar esta restricción cerrará la restricción activa actual en el historial."
          : ""}
      </p>

      <div className="space-y-1">
        <label
          htmlFor="restriction-reason"
          className="block text-sm font-medium text-foreground"
        >
          Motivo (obligatorio)
        </label>
        <textarea
          id="restriction-reason"
          name="reason"
          required
          rows={2}
          maxLength={500}
          placeholder="Describí el motivo operativo para el registro histórico"
          aria-invalid={state?.fieldErrors?.reason ? "true" : undefined}
          className={`${fieldClass} min-h-20`}
        />
        {state?.fieldErrors?.reason ? (
          <p className="text-xs text-status-no-show">
            {state.fieldErrors.reason}
          </p>
        ) : null}
      </div>

      <ActionFeedback state={state} />

      <button type="submit" disabled={pending} className={primaryButtonClass}>
        {pending
          ? "Aplicando…"
          : currentRestriction
            ? "Reemplazar restricción"
            : "Aplicar restricción"}
      </button>
    </form>
  );
}

export function RemoveRestrictionForm({ action }: { action: CustomerAction }) {
  const [idempotencyKey, setIdempotencyKey] = useState(() =>
    makeClientIdempotencyKey("ope04-unrestrict"),
  );
  const [formKey, setFormKey] = useState(0);

  const wrappedAction: CustomerAction = async (previous, formData) => {
    const result = await action(previous, formData);
    if (result.kind === "ok") {
      setIdempotencyKey(makeClientIdempotencyKey("ope04-unrestrict"));
      setFormKey((count) => count + 1);
    }
    return result;
  };

  const [state, formAction, pending] = useActionState(wrappedAction, null);

  return (
    <form key={formKey} action={formAction} className="space-y-4">
      <input type="hidden" name="idempotencyKey" value={idempotencyKey} />

      <div className="space-y-1">
        <label
          htmlFor="remove-restriction-reason"
          className="block text-sm font-medium text-foreground"
        >
          Motivo para quitar la restricción (obligatorio)
        </label>
        <textarea
          id="remove-restriction-reason"
          name="reason"
          required
          rows={2}
          maxLength={500}
          placeholder="Ej. Revisión completada con el cliente"
          aria-invalid={state?.fieldErrors?.reason ? "true" : undefined}
          className={`${fieldClass} min-h-20`}
        />
        {state?.fieldErrors?.reason ? (
          <p className="text-xs text-status-no-show">
            {state.fieldErrors.reason}
          </p>
        ) : null}
      </div>

      <ActionFeedback state={state} />

      <button type="submit" disabled={pending} className={secondaryButtonClass}>
        {pending ? "Quitando…" : "Quitar restricción activa"}
      </button>
    </form>
  );
}
