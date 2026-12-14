"use client";

import type { RestrictionKind } from "@agendoxa/shared";
import Link from "next/link";
import { startTransition, useActionState, useRef, useState } from "react";
import type { CustomerAction, CustomerActionResult } from "./customer-actions";

const fieldClass = "crm-field";
const primaryButtonClass = "crm-button primary";
const secondaryButtonClass = "crm-button";

function makeClientIdempotencyKey(prefix: string): string {
  if (typeof crypto !== "undefined" && "randomUUID" in crypto) {
    return `${prefix}-${crypto.randomUUID()}`;
  }
  return `${prefix}-${Date.now()}-${Math.random().toString(16).slice(2, 14)}`;
}

function useCustomerForm(action: CustomerAction) {
  const attempt = useRef<{ payload: string; formData: FormData } | null>(null);
  const [state, formAction, pending] = useActionState<
    CustomerActionResult | null,
    FormData
  >(async (previous, formData) => {
    const payload = JSON.stringify(
      [...formData].filter(([key]) => key !== "idempotencyKey"),
    );
    const prior = attempt.current;
    if (prior?.payload === payload) {
      formData = prior.formData;
    } else {
      formData.set("idempotencyKey", makeClientIdempotencyKey("ope04"));
      attempt.current = { payload, formData };
    }
    try {
      const result = await action(previous, formData);
      if (!result.retrySameRequest) attempt.current = null;
      return result;
    } catch {
      return {
        kind: "error",
        message:
          "No pudimos confirmar el resultado. Reintentá el mismo envío para recuperarlo.",
        retrySameRequest: true,
      };
    }
  }, null);
  function retry() {
    const previous = attempt.current;
    if (previous) startTransition(() => formAction(previous.formData));
  }
  return { state, formAction, pending, retry };
}

function ActionFeedback({
  state,
  tenantId,
  retry,
  pending,
}: {
  state: CustomerActionResult | null;
  tenantId?: string;
  retry: () => void;
  pending: boolean;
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
      {state.retrySameRequest ? (
        <button
          type="button"
          onClick={retry}
          disabled={pending}
          className={secondaryButtonClass}
        >
          Reintentar el mismo envío
        </button>
      ) : null}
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
  const { state, formAction, pending, retry } = useCustomerForm(action);

  return (
    <form action={formAction} className="space-y-4">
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
            aria-describedby={
              state?.fieldErrors?.fullName ? "create-name-error" : undefined
            }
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
            <p id="create-name-error" className="text-sm text-status-no-show">
              {state.fieldErrors.fullName}
            </p>
          ) : null}
        </div>

        <div className="space-y-1">
          <label
            htmlFor="create-customer-phone"
            className="block text-sm font-medium text-foreground"
          >
            Teléfono con código de país (opcional)
          </label>
          <input
            id="create-customer-phone"
            aria-describedby={
              state?.fieldErrors?.phone
                ? "create-phone-error"
                : "create-phone-hint"
            }
            name="phone"
            type="tel"
            autoComplete="tel"
            placeholder="+5491122334455"
            aria-invalid={state?.fieldErrors?.phone ? "true" : undefined}
            className={`${fieldClass} font-mono`}
          />
          <p id="create-phone-hint" className="text-sm text-muted">
            Sin teléfono el cliente queda registrado, pero no recibirá avisos
            automáticos.
          </p>
          {state?.fieldErrors?.phone ? (
            <p id="create-phone-error" className="text-sm text-status-no-show">
              {state.fieldErrors.phone}
            </p>
          ) : null}
        </div>
      </div>

      <ActionFeedback
        state={state}
        retry={retry}
        pending={pending}
        tenantId={tenantId}
      />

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
  const { state, formAction, pending, retry } = useCustomerForm(action);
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
            aria-describedby={
              state?.fieldErrors?.fullName ? "edit-name-error" : undefined
            }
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
            <p id="edit-name-error" className="text-sm text-status-no-show">
              {state.fieldErrors.fullName}
            </p>
          ) : null}
        </div>

        <div className="space-y-1">
          <label
            htmlFor="edit-customer-phone"
            className="block text-sm font-medium text-foreground"
          >
            {canAddPhone
              ? "Agregar teléfono con código de país"
              : "Teléfono registrado"}
          </label>
          {canAddPhone ? (
            <>
              <input
                key="add-phone"
                aria-describedby={
                  state?.fieldErrors?.phone ? "edit-phone-error" : undefined
                }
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
                key="registered-phone"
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
            <p id="edit-phone-error" className="text-sm text-status-no-show">
              {state.fieldErrors.phone}
            </p>
          ) : null}
        </div>
      </div>

      <ActionFeedback state={state} retry={retry} pending={pending} />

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
  const { state, formAction, pending, retry } = useCustomerForm(action);

  return (
    <form action={formAction} className="space-y-4">
      <div className="space-y-1">
        <fieldset
          aria-describedby={
            state?.fieldErrors?.kind ? "kind-error" : "restriction-description"
          }
        >
          <legend className="mb-2 text-sm font-medium">
            Tipo de restricción
          </legend>
          <div className="flex flex-wrap gap-2">
            {(["BLOCKED", "FULL_PREPAYMENT"] as const).map((kind) => (
              <label className="crm-choice" key={kind}>
                <input
                  type="radio"
                  name="kind"
                  value={kind}
                  checked={kind === selectedKind}
                  onChange={() => setSelectedKind(kind)}
                />
                {kind === "BLOCKED" ? "Bloquear" : "Exigir pago total (100%)"}
              </label>
            ))}
          </div>
        </fieldset>
        {state?.fieldErrors?.kind ? (
          <p id="kind-error" className="text-sm text-status-no-show">
            {state.fieldErrors.kind}
          </p>
        ) : null}
      </div>

      <p id="restriction-description" className="text-sm text-muted">
        {selectedKind === "BLOCKED"
          ? "Para dar un turno desde el CRM hace falta confirmar una excepción."
          : "Exige el pago total. La versión actual del CRM rechaza el alta de turnos para esta restricción."}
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
          aria-describedby={
            state?.fieldErrors?.reason ? "restriction-error" : undefined
          }
          name="reason"
          required
          rows={2}
          maxLength={500}
          placeholder="Describí el motivo operativo para el registro histórico"
          aria-invalid={state?.fieldErrors?.reason ? "true" : undefined}
          className={`${fieldClass} min-h-20`}
        />
        {state?.fieldErrors?.reason ? (
          <p id="restriction-error" className="text-sm text-status-no-show">
            {state.fieldErrors.reason}
          </p>
        ) : null}
      </div>

      <ActionFeedback state={state} retry={retry} pending={pending} />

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
  const { state, formAction, pending, retry } = useCustomerForm(action);

  return (
    <form action={formAction} className="space-y-4">
      <div className="space-y-1">
        <label
          htmlFor="remove-restriction-reason"
          className="block text-sm font-medium text-foreground"
        >
          Motivo para quitar la restricción (obligatorio)
        </label>
        <textarea
          id="remove-restriction-reason"
          aria-describedby={
            state?.fieldErrors?.reason ? "remove-restriction-error" : undefined
          }
          name="reason"
          required
          rows={2}
          maxLength={500}
          placeholder="Ej. Revisión completada con el cliente"
          aria-invalid={state?.fieldErrors?.reason ? "true" : undefined}
          className={`${fieldClass} min-h-20`}
        />
        {state?.fieldErrors?.reason ? (
          <p
            id="remove-restriction-error"
            className="text-sm text-status-no-show"
          >
            {state.fieldErrors.reason}
          </p>
        ) : null}
      </div>

      <ActionFeedback state={state} retry={retry} pending={pending} />

      <button type="submit" disabled={pending} className={secondaryButtonClass}>
        {pending ? "Quitando…" : "Quitar restricción activa"}
      </button>
    </form>
  );
}
