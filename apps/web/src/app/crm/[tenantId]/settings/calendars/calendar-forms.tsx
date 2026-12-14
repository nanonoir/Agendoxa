"use client";

import { useActionState, useRef, useState, type ReactNode } from "react";
import { FloppyDiskIcon } from "@phosphor-icons/react/dist/ssr/FloppyDisk";
import { FunnelIcon } from "@phosphor-icons/react/dist/ssr/Funnel";
import { CrmAlert, FieldError, fieldProps } from "@/components/crm-alert";
import {
  useFormValidation,
  type FieldErrors,
} from "@/components/use-form-validation";
import { CrmSelect } from "../../CrmSelect";
import { DateField, isClockText, TimeField } from "../../DateField";
import type { CalendarAction, CalendarResult } from "./calendar-actions";

const inputLabel = "grid min-w-0 content-start gap-1 text-sm font-medium";
const emptyException = {
  kind: "BLOCK",
  startDate: "",
  startTime: "",
  endDate: "",
  endTime: "",
  reason: "",
};
const isoDate = /^\d{4}-\d{2}-\d{2}$/;

export function Feedback({ result }: { result: CalendarResult | null }) {
  if (!result) return null;
  return (
    <CrmAlert variant={result.kind === "error" ? "error" : "success"}>
      <p>{result.message}</p>
    </CrmAlert>
  );
}

export function useCalendarAction(action: CalendarAction) {
  const attempt = useRef<{ signature: string; key: string } | null>(null);
  return useActionState<CalendarResult | null, FormData>(
    async (previous, values) => {
      const signature = JSON.stringify(
        [...values.entries()].filter(([key]) => !key.startsWith("$ACTION_")),
      );
      const key =
        attempt.current?.signature === signature
          ? attempt.current.key
          : crypto.randomUUID();
      attempt.current = { signature, key };
      values.set("requestKey", key);
      const result = await action(previous, values);
      if (!result.retry) attempt.current = null;
      return result;
    },
    null,
  );
}

export function CalendarButton({
  action,
  children,
  label,
}: {
  action: CalendarAction;
  children: ReactNode;
  label?: string;
}) {
  const [result, submit, pending] = useCalendarAction(action);
  return (
    <form action={submit} className="space-y-2">
      <button
        type="submit"
        disabled={pending}
        aria-label={label}
        className="crm-button"
      >
        {pending ? "Guardando…" : children}
      </button>
      <Feedback result={result} />
    </form>
  );
}

/** The `from`/`to` day filter of the exceptions list (a plain GET form). */
export function ExceptionFilters({
  resourceId,
  timeZone,
  startDate,
  endDate,
}: {
  resourceId?: string;
  timeZone: string;
  startDate: string;
  endDate: string;
}) {
  const { errors, onSubmit } = useFormValidation((form) => {
    const data = new FormData(form);
    const from = String(data.get("from") ?? "");
    const to = String(data.get("to") ?? "");
    const found: FieldErrors = {};
    if (!isoDate.test(from))
      found["exceptions-from"] = "Elegí la fecha inicial.";
    if (!isoDate.test(to)) found["exceptions-to"] = "Elegí la fecha final.";
    else if (isoDate.test(from) && to < from)
      found["exceptions-to"] =
        "La fecha final no puede ser anterior a la inicial.";
    return found;
  });
  return (
    <form
      method="get"
      noValidate
      onSubmit={onSubmit}
      className="flex flex-wrap items-start gap-2"
    >
      {resourceId && <input type="hidden" name="resource" value={resourceId} />}
      <div className="grid min-w-0 gap-1 text-sm">
        <span aria-hidden="true">Desde</span>
        <DateField
          id="exceptions-from"
          label="Desde"
          timeZone={timeZone}
          name="from"
          defaultValue={startDate}
          required
          invalid={!!errors["exceptions-from"]}
          describedBy={
            fieldProps("exceptions-from", errors["exceptions-from"])[
              "aria-describedby"
            ]
          }
        />
        <FieldError forId="exceptions-from">
          {errors["exceptions-from"]}
        </FieldError>
      </div>
      <div className="grid min-w-0 gap-1 text-sm">
        <span aria-hidden="true">Hasta</span>
        <DateField
          id="exceptions-to"
          label="Hasta"
          timeZone={timeZone}
          name="to"
          defaultValue={endDate}
          required
          invalid={!!errors["exceptions-to"]}
          describedBy={
            fieldProps("exceptions-to", errors["exceptions-to"])[
              "aria-describedby"
            ]
          }
        />
        <FieldError forId="exceptions-to">{errors["exceptions-to"]}</FieldError>
      </div>
      <button type="submit" className="crm-button mt-6">
        <FunnelIcon aria-hidden="true" size={18} />
        Filtrar
      </button>
    </form>
  );
}

export function ExceptionEditor({
  action,
  timeZone,
}: {
  action: CalendarAction;
  timeZone: string;
}) {
  const [draft, setDraft] = useState(emptyException);
  const [result, submit, pending] = useCalendarAction(
    async (previous, values) => {
      const next = await action(previous, values);
      if (next.kind === "success") setDraft(emptyException);
      return next;
    },
  );
  const { errors, onSubmit, setErrors } = useFormValidation(() => {
    const found: FieldErrors = {};
    const { startDate, startTime, endDate, endTime } = draft;
    if (!isoDate.test(startDate))
      found["exception-start-date"] = "Elegí la fecha de inicio.";
    if (!isClockText(startTime))
      found["exception-start-time"] = startTime
        ? "Ingresá una hora de inicio válida (HH:MM)."
        : "Elegí la hora de inicio.";
    if (!isoDate.test(endDate))
      found["exception-end-date"] = "Elegí la fecha de fin.";
    if (!isClockText(endTime))
      found["exception-end-time"] = endTime
        ? "Ingresá una hora de fin válida (HH:MM)."
        : "Elegí la hora de fin.";
    if (
      Object.keys(found).length === 0 &&
      local(endDate, endTime) <= local(startDate, startTime)
    )
      found["exception-end-date"] = "El fin debe ser posterior al inicio.";
    return found;
  });
  const change = (values: Partial<typeof emptyException>) => {
    setDraft((current) => ({ ...current, ...values }));
    setErrors({});
  };
  function local(date: string, time: string) {
    return date && time ? `${date}T${time}` : "";
  }
  const field = (id: string) => ({
    invalid: !!errors[id],
    describedBy: fieldProps(id, errors[id])["aria-describedby"],
  });

  return (
    <form
      action={submit}
      noValidate
      onSubmit={onSubmit}
      // React Aria fields restore mount values on the reset after an action.
      onResetCapture={(event) => event.preventDefault()}
      className="space-y-3 border-t border-border pt-4"
    >
      <input
        type="hidden"
        name="start"
        value={local(draft.startDate, draft.startTime)}
      />
      <input
        type="hidden"
        name="end"
        value={local(draft.endDate, draft.endTime)}
      />
      <fieldset disabled={pending} className="grid gap-3 sm:grid-cols-2">
        <legend className="mb-3 text-sm font-semibold">Nueva excepción</legend>
        <div className={`${inputLabel} sm:col-span-2`}>
          <span aria-hidden="true">Tipo</span>
          <CrmSelect
            label="Tipo de excepción"
            name="kind"
            value={draft.kind}
            options={[
              { value: "BLOCK", label: "Bloqueo" },
              { value: "OPENING", label: "Apertura extraordinaria" },
            ]}
            onValueChange={(kind) => change({ kind })}
          />
        </div>
        <fieldset className="grid min-w-0 content-start gap-2">
          <legend className="mb-1 text-sm font-medium">
            Inicio de la excepción
          </legend>
          <DateField
            id="exception-start-date"
            label="Fecha de inicio de la excepción"
            timeZone={timeZone}
            required
            {...field("exception-start-date")}
            value={draft.startDate}
            onValueChange={(startDate) => change({ startDate })}
          />
          <FieldError forId="exception-start-date">
            {errors["exception-start-date"]}
          </FieldError>
          <TimeField
            id="exception-start-time"
            label="Hora de inicio de la excepción"
            required
            {...field("exception-start-time")}
            value={draft.startTime}
            onValueChange={(startTime) => change({ startTime })}
          />
          <FieldError forId="exception-start-time">
            {errors["exception-start-time"]}
          </FieldError>
        </fieldset>
        <fieldset className="grid min-w-0 content-start gap-2">
          <legend className="mb-1 text-sm font-medium">
            Fin de la excepción
          </legend>
          <DateField
            id="exception-end-date"
            label="Fecha de fin de la excepción"
            timeZone={timeZone}
            required
            {...field("exception-end-date")}
            value={draft.endDate}
            onValueChange={(endDate) => change({ endDate })}
          />
          <FieldError forId="exception-end-date">
            {errors["exception-end-date"]}
          </FieldError>
          <TimeField
            id="exception-end-time"
            label="Hora de fin de la excepción"
            required
            {...field("exception-end-time")}
            value={draft.endTime}
            onValueChange={(endTime) => change({ endTime })}
          />
          <FieldError forId="exception-end-time">
            {errors["exception-end-time"]}
          </FieldError>
        </fieldset>
        <label className={`${inputLabel} sm:col-span-2`}>
          Motivo (opcional)
          <input
            name="reason"
            className="crm-field"
            maxLength={500}
            value={draft.reason}
            onChange={(event) => change({ reason: event.target.value })}
          />
        </label>
      </fieldset>
      <button type="submit" className="crm-button primary" disabled={pending}>
        <FloppyDiskIcon aria-hidden="true" size={18} />
        {pending ? "Guardando…" : "Guardar excepción"}
      </button>
      <Feedback result={result} />
    </form>
  );
}
