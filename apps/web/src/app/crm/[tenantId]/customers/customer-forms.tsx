"use client";

import type { RestrictionKind } from "@agendoxa/shared";
import Link from "next/link";
import { startTransition, useActionState, useRef, useState } from "react";
import { CrmAlert, FieldError, fieldProps } from "@/components/crm-alert";
import { useFormValidation } from "@/components/use-form-validation";
import { UNCERTAIN_ERROR } from "@/lib/api/crm-errors.mjs";
import type { CustomerAction, CustomerActionResult } from "./customer-actions";

const fieldClass = "crm-field";
const primaryButtonClass = "crm-button primary";
const secondaryButtonClass = "crm-button";

const NAME_REQUIRED = "Ingresá el nombre y apellido del cliente.";
const REASON_REQUIRED = "Ingresá un motivo de entre 1 y 500 caracteres.";
const PHONE_FORMAT =
  "Ingresá el teléfono con código de país, sin espacios (por ejemplo, +5491122334455).";
// phoneE164Schema: + then 2 to 15 digits, the first not 0.
const PHONE_PATTERN = "\\+[1-9][0-9]{1,14}";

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
        message: UNCERTAIN_ERROR,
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
    <CrmAlert
      variant={isError ? "error" : "success"}
      actions={
        <>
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
            <Link
              href={`/crm/${tenantId}/customers/${state.createdCustomerId}`}
              className="crm-button"
            >
              Abrir ficha del cliente
            </Link>
          ) : null}
        </>
      }
    >
      <p>{state.message}</p>
    </CrmAlert>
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
  const { errors, onSubmit, clear } = useFormValidation();
  const nameError = errors.fullName ?? state?.fieldErrors?.fullName;
  const phoneError = errors.phone ?? state?.fieldErrors?.phone;

  return (
    <form
      action={formAction}
      noValidate
      onSubmit={onSubmit}
      onInput={clear}
      className="space-y-4"
    >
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
            {...fieldProps("create-customer-name", nameError)}
            name="fullName"
            type="text"
            required
            data-required-message={NAME_REQUIRED}
            maxLength={120}
            autoComplete="name"
            placeholder="Ej. María Pérez"
            className={fieldClass}
          />
          <FieldError forId="create-customer-name">{nameError}</FieldError>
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
            {...fieldProps(
              "create-customer-phone",
              phoneError,
              "create-phone-hint",
            )}
            name="phone"
            type="tel"
            pattern={PHONE_PATTERN}
            data-pattern-message={PHONE_FORMAT}
            autoComplete="tel"
            placeholder="+5491122334455"
            className={`${fieldClass} font-mono`}
          />
          <p id="create-phone-hint" className="text-sm text-muted">
            Sin teléfono el cliente queda registrado, pero no recibirá avisos
            automáticos.
          </p>
          <FieldError forId="create-customer-phone">{phoneError}</FieldError>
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
  const { errors, onSubmit, clear } = useFormValidation();
  const canAddPhone = initialPhone === null;
  const nameError = errors.fullName ?? state?.fieldErrors?.fullName;
  const phoneError = errors.phone ?? state?.fieldErrors?.phone;

  return (
    <form
      action={formAction}
      noValidate
      onSubmit={onSubmit}
      onInput={clear}
      className="space-y-4"
    >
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
            {...fieldProps("edit-customer-name", nameError)}
            name="fullName"
            type="text"
            required
            data-required-message={NAME_REQUIRED}
            maxLength={120}
            defaultValue={initialFullName ?? ""}
            placeholder="Ingresá nombre y apellido"
            className={fieldClass}
          />
          <FieldError forId="edit-customer-name">{nameError}</FieldError>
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
                {...fieldProps("edit-customer-phone", phoneError)}
                id="edit-customer-phone"
                name="phone"
                type="tel"
                pattern={PHONE_PATTERN}
                data-pattern-message={PHONE_FORMAT}
                placeholder="+5491122334455"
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
          <FieldError forId="edit-customer-phone">{phoneError}</FieldError>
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
  const { errors, onSubmit, clear } = useFormValidation();
  const kindError = errors.kind ?? state?.fieldErrors?.kind;
  const reasonError = errors.reason ?? state?.fieldErrors?.reason;

  return (
    <form
      action={formAction}
      noValidate
      onSubmit={onSubmit}
      onInput={clear}
      className="space-y-4"
    >
      <div className="space-y-1">
        <fieldset
          aria-describedby={
            kindError ? "restriction-kind-error" : "restriction-description"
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
        <FieldError forId="restriction-kind">{kindError}</FieldError>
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
          {...fieldProps("restriction-reason", reasonError)}
          name="reason"
          required
          data-required-message={REASON_REQUIRED}
          rows={2}
          maxLength={500}
          placeholder="Describí el motivo operativo para el registro histórico"
          className={`${fieldClass} min-h-20`}
        />
        <FieldError forId="restriction-reason">{reasonError}</FieldError>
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
  const { errors, onSubmit, clear } = useFormValidation();
  const reasonError = errors.reason ?? state?.fieldErrors?.reason;

  return (
    <form
      action={formAction}
      noValidate
      onSubmit={onSubmit}
      onInput={clear}
      className="space-y-4"
    >
      <div className="space-y-1">
        <label
          htmlFor="remove-restriction-reason"
          className="block text-sm font-medium text-foreground"
        >
          Motivo para quitar la restricción (obligatorio)
        </label>
        <textarea
          id="remove-restriction-reason"
          {...fieldProps("remove-restriction-reason", reasonError)}
          name="reason"
          required
          data-required-message={REASON_REQUIRED}
          rows={2}
          maxLength={500}
          placeholder="Ej. Revisión completada con el cliente"
          className={`${fieldClass} min-h-20`}
        />
        <FieldError forId="remove-restriction-reason">{reasonError}</FieldError>
      </div>

      <ActionFeedback state={state} retry={retry} pending={pending} />

      <button type="submit" disabled={pending} className={secondaryButtonClass}>
        {pending ? "Quitando…" : "Quitar restricción activa"}
      </button>
    </form>
  );
}
