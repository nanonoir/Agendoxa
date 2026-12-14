"use client";

import { startTransition, useActionState, useRef, useState } from "react";
import { CrmAlert, FieldError, fieldProps } from "@/components/crm-alert";
import { useFormValidation } from "@/components/use-form-validation";
import { UNCERTAIN_ERROR } from "@/lib/api/crm-errors.mjs";
import { noticeLabel } from "../booking-history.mjs";
import {
  outcomeLabel,
  type LifecycleActions,
  type LifecycleResult,
} from "../booking-lifecycle.mjs";

type Action = (
  previous: LifecycleResult | null,
  form: FormData,
) => Promise<LifecycleResult>;

const fieldClass = "crm-field";
const primaryClass = "crm-button primary";
const secondaryClass = "crm-button";
const dangerClass = "crm-button danger";
const choiceClass = "crm-choice flex-1";
const subsectionClass =
  "space-y-3 border-t border-border pt-4 first:border-0 first:pt-0";

const newKey = () => `res04-${crypto.randomUUID()}`;

// One Idempotency-Key per intended change, as the customer forms do: the
// same fields keep the key so a retry recovers the first answer, and any
// change gets a new one. Success is shown only after the API confirmed it.
function useLifecycleForm(
  action: Action,
  onSuccess: (message: string) => void,
) {
  const attempt = useRef<{ payload: string; form: FormData } | null>(null);
  const [state, formAction, pending] = useActionState<
    LifecycleResult | null,
    FormData
  >(async (previous, form) => {
    const payload = JSON.stringify(
      [...form].filter(([key]) => key !== "idempotencyKey"),
    );
    if (attempt.current?.payload === payload) form = attempt.current.form;
    else {
      form.set("idempotencyKey", newKey());
      attempt.current = { payload, form };
    }
    try {
      const result = await action(previous, form);
      if (!result.retrySameRequest) attempt.current = null;
      if (result.kind === "ok") {
        onSuccess(result.message);
        return null;
      }
      return result;
    } catch {
      return {
        kind: "error",
        message: UNCERTAIN_ERROR,
        retrySameRequest: true,
      };
    }
  }, null);
  const retry = () => {
    const previous = attempt.current;
    if (previous) startTransition(() => formAction(previous.form));
  };
  return { state, formAction, pending, retry };
}

function Failure({
  state,
  pending,
  retry,
}: {
  state: LifecycleResult | null;
  pending: boolean;
  retry: () => void;
}) {
  if (!state) return null;
  return (
    <CrmAlert
      variant={state.lateChange ? "warning" : "error"}
      actions={
        state.retrySameRequest ? (
          <button
            type="button"
            onClick={retry}
            disabled={pending}
            className={secondaryClass}
          >
            Reintentar el mismo envío
          </button>
        ) : undefined
      }
    >
      <p>{state.message}</p>
    </CrmAlert>
  );
}

function Reason({
  id,
  label,
  required,
  requiredMessage,
  error,
}: {
  id: string;
  label: string;
  required: boolean;
  requiredMessage: string;
  error?: string;
}) {
  return (
    <div className="space-y-1">
      <label htmlFor={id} className="block text-sm font-medium">
        {label}
      </label>
      <textarea
        id={id}
        name="reason"
        rows={2}
        maxLength={500}
        required={required}
        data-required-message={requiredMessage}
        {...fieldProps(id, error)}
        className={`${fieldClass} min-h-20`}
      />
      <FieldError forId={id}>{error}</FieldError>
    </div>
  );
}

export function BookingLifecycle({
  actions,
  noticeMinutes,
  slot,
  cancelAction,
  recordAction,
  correctAction,
}: {
  actions: LifecycleActions;
  noticeMinutes: number;
  slot: { startAt: string; resourceId: string };
  cancelAction: Action;
  recordAction: Action;
  correctAction: Action;
}) {
  // Outlives the form that succeeded: the refreshed booking may no longer
  // offer it.
  const [done, setDone] = useState<string | null>(null);
  const offered = actions.cancel || actions.record || actions.correctTo;
  if (!offered && !done) return null;
  return (
    <section
      aria-labelledby="booking-actions"
      className="space-y-4 rounded-xl border border-border bg-surface p-4 sm:p-6"
    >
      <h2 id="booking-actions" className="text-lg font-semibold">
        Acciones
      </h2>
      {done ? (
        <CrmAlert variant="success">
          <p>{done}</p>
        </CrmAlert>
      ) : null}
      {actions.record ? (
        <RecordForm action={recordAction} onSuccess={setDone} />
      ) : null}
      {actions.correctTo ? (
        <CorrectForm
          to={actions.correctTo}
          action={correctAction}
          onSuccess={setDone}
        />
      ) : null}
      {actions.cancel ? (
        <CancelForm
          options={actions.cancel}
          noticeMinutes={noticeMinutes}
          slot={slot}
          action={cancelAction}
          onSuccess={setDone}
        />
      ) : null}
    </section>
  );
}

function RecordForm({
  action,
  onSuccess,
}: {
  action: Action;
  onSuccess: (message: string) => void;
}) {
  const { state, formAction, pending, retry } = useLifecycleForm(
    action,
    onSuccess,
  );
  const { errors, onSubmit, clear } = useFormValidation();
  return (
    <form
      action={formAction}
      noValidate
      onSubmit={onSubmit}
      onInput={clear}
      className={subsectionClass}
    >
      <fieldset
        className="space-y-2"
        aria-invalid={errors.outcome ? true : undefined}
        aria-describedby={errors.outcome ? "record-outcome-error" : undefined}
      >
        <legend className="mb-2 font-medium">¿Cómo terminó el turno?</legend>
        <div className="flex flex-col gap-2 sm:flex-row">
          {(["COMPLETED", "NO_SHOW"] as const).map((outcome) => (
            <label key={outcome} className={choiceClass}>
              <input
                type="radio"
                name="outcome"
                value={outcome}
                required
                data-required-message="Elegí si asistió o estuvo ausente."
              />
              {outcomeLabel(outcome)}
            </label>
          ))}
        </div>
        <FieldError forId="record-outcome">{errors.outcome}</FieldError>
      </fieldset>
      <Failure state={state} pending={pending} retry={retry} />
      <button type="submit" disabled={pending} className={primaryClass}>
        {pending ? "Registrando…" : "Registrar resultado"}
      </button>
    </form>
  );
}

function CorrectForm({
  to,
  action,
  onSuccess,
}: {
  to: "COMPLETED" | "NO_SHOW";
  action: Action;
  onSuccess: (message: string) => void;
}) {
  const { state, formAction, pending, retry } = useLifecycleForm(
    action,
    onSuccess,
  );
  const from = to === "COMPLETED" ? "NO_SHOW" : "COMPLETED";
  const { errors, onSubmit, clear } = useFormValidation();
  return (
    <form
      action={formAction}
      noValidate
      onSubmit={onSubmit}
      onInput={clear}
      className={subsectionClass}
    >
      <input type="hidden" name="outcome" value={to} />
      <p className="text-sm">
        Resultado registrado: <strong>{outcomeLabel(from)}</strong>. Si fue un
        error, corregilo a <strong>{outcomeLabel(to).toLowerCase()}</strong>.
      </p>
      <Reason
        id="correct-reason"
        label="Motivo de la corrección (obligatorio)"
        required
        requiredMessage="Contá por qué corregís el resultado."
        error={errors.reason ?? state?.fieldErrors?.reason}
      />
      <Failure state={state} pending={pending} retry={retry} />
      <button type="submit" disabled={pending} className={secondaryClass}>
        {pending
          ? "Corrigiendo…"
          : `Corregir a ${outcomeLabel(to).toLowerCase()}`}
      </button>
    </form>
  );
}

function CancelForm({
  options,
  noticeMinutes,
  slot,
  action,
  onSuccess,
}: {
  options: NonNullable<LifecycleActions["cancel"]>;
  noticeMinutes: number;
  slot: { startAt: string; resourceId: string };
  action: Action;
  onSuccess: (message: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [cause, setCause] = useState(
    options.customerRequest ? "CUSTOMER_REQUEST" : "BUSINESS_OPERATIONAL",
  );
  const { state, formAction, pending, retry } = useLifecycleForm(
    action,
    onSuccess,
  );
  const { errors, onSubmit, clear } = useFormValidation();
  if (!open)
    return (
      <div className={subsectionClass}>
        <button
          type="button"
          onClick={() => setOpen(true)}
          className={secondaryClass}
        >
          Cancelar turno…
        </button>
      </div>
    );
  const customer = cause === "CUSTOMER_REQUEST";
  // Late when this screen computes it, or when the API says so.
  const late = customer && (options.late || state?.lateChange === true);
  return (
    <form
      action={formAction}
      noValidate
      onSubmit={onSubmit}
      onInput={clear}
      className={subsectionClass}
    >
      <input type="hidden" name="startAt" value={slot.startAt} />
      <input type="hidden" name="resourceId" value={slot.resourceId} />
      <fieldset className="space-y-2">
        <legend className="mb-2 font-medium">
          ¿Quién pide la cancelación?
        </legend>
        <div className="flex flex-col gap-2 sm:flex-row">
          {options.customerRequest ? (
            <label className={choiceClass}>
              <input
                type="radio"
                name="cause"
                value="CUSTOMER_REQUEST"
                checked={customer}
                onChange={() => setCause("CUSTOMER_REQUEST")}
              />
              El cliente
            </label>
          ) : null}
          <label className={choiceClass}>
            <input
              type="radio"
              name="cause"
              value="BUSINESS_OPERATIONAL"
              checked={!customer}
              onChange={() => setCause("BUSINESS_OPERATIONAL")}
            />
            El negocio
          </label>
        </div>
        {options.customerRequest ? null : (
          <p className="text-sm text-muted">
            El turno ya empezó: solo el negocio puede cancelarlo.
          </p>
        )}
      </fieldset>
      <Reason
        id="cancel-reason"
        label={
          customer ? "Motivo (opcional)" : "Motivo del negocio (obligatorio)"
        }
        required={!customer}
        requiredMessage="Contá el motivo del negocio para cancelar."
        error={errors.reason ?? state?.fieldErrors?.reason}
      />
      {late ? (
        <CrmAlert variant="warning">
          <p>
            Faltan menos de {noticeLabel(noticeMinutes)} para el turno: queda
            registrada como cancelación tardía.
          </p>
          <label className="flex min-h-11 items-center gap-2">
            <input
              type="checkbox"
              name="acceptLate"
              required
              data-required-message="Confirmá que el cliente acepta la consecuencia de cancelar tarde."
              aria-invalid={errors.acceptLate ? true : undefined}
              aria-describedby={
                errors.acceptLate ? "cancel-accept-late-error" : undefined
              }
            />
            El cliente acepta la consecuencia de cancelar tarde
          </label>
          <FieldError forId="cancel-accept-late">
            {errors.acceptLate}
          </FieldError>
        </CrmAlert>
      ) : null}
      <p className="text-sm text-muted">
        Se libera el horario y no se puede deshacer.
      </p>
      <Failure state={state} pending={pending} retry={retry} />
      <div className="flex flex-col gap-2 sm:flex-row">
        <button type="submit" disabled={pending} className={dangerClass}>
          {pending ? "Cancelando…" : "Sí, cancelar el turno"}
        </button>
        <button
          type="button"
          onClick={() => setOpen(false)}
          disabled={pending}
          className={secondaryClass}
        >
          Volver
        </button>
      </div>
    </form>
  );
}
