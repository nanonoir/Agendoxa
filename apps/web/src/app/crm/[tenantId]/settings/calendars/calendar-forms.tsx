"use client";

import { useActionState, useRef, useState, type ReactNode } from "react";
import { FloppyDiskIcon } from "@phosphor-icons/react/dist/ssr/FloppyDisk";
import { PlusIcon } from "@phosphor-icons/react/dist/ssr/Plus";
import { TrashIcon } from "@phosphor-icons/react/dist/ssr/Trash";
import { weekdays, type WeeklyRule } from "@/lib/api/calendar-contract.mjs";
import { CrmSelect } from "../../CrmSelect";
import { DateField, TimeField } from "../../DateField";
import type { CalendarAction, CalendarResult } from "./calendar-actions";

import { weekdayNames } from "./weekday-names";

const inputLabel = "grid min-w-0 content-start gap-1 text-sm font-medium";
const emptyException = {
  kind: "BLOCK",
  startDate: "",
  startTime: "",
  endDate: "",
  endTime: "",
  reason: "",
};

function Feedback({ result }: { result: CalendarResult | null }) {
  if (!result) return null;
  return (
    <p role={result.kind === "error" ? "alert" : "status"} className="text-sm">
      {result.message}
    </p>
  );
}

function useCalendarAction(action: CalendarAction) {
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

export function WeeklyEditor({
  action,
  initialRules,
}: {
  action: CalendarAction;
  initialRules: WeeklyRule[];
}) {
  const [result, submit, pending] = useCalendarAction(action);
  const [rows, setRows] = useState(() =>
    initialRules.map((rule, id) => ({ ...rule, id })),
  );
  const nextId = useRef(initialRules.length);

  function changeRow(id: number, values: Partial<WeeklyRule>) {
    setRows((current) =>
      current.map((row) => (row.id === id ? { ...row, ...values } : row)),
    );
  }

  return (
    <form
      action={submit}
      // React Aria fields restore mount values on the reset after an action.
      onResetCapture={(event) => event.preventDefault()}
      className="space-y-3"
    >
      <fieldset disabled={pending} className="space-y-3">
        {rows.length === 0 && (
          <p className="text-sm text-muted">Sin franjas semanales.</p>
        )}
        {rows.map((row, index) => (
          <fieldset
            key={row.id}
            className="grid min-w-0 grid-cols-2 items-end gap-2 rounded-xl border border-border p-3 sm:grid-cols-[1fr_1fr_1fr_auto]"
          >
            <legend className="px-1 text-sm text-muted">
              Franja {index + 1}
            </legend>
            <div className={`${inputLabel} col-span-2 sm:col-span-1`}>
              <span aria-hidden="true">Día</span>
              <CrmSelect
                label={`Día de la franja ${index + 1}`}
                name="weekday"
                value={row.weekday}
                options={weekdays.map((day) => ({
                  value: day,
                  label: weekdayNames[day],
                }))}
                onValueChange={(value) => {
                  const day = weekdays.find((weekday) => weekday === value);
                  if (day) changeRow(row.id, { weekday: day });
                }}
              />
            </div>
            <div className={inputLabel}>
              <span aria-hidden="true">Inicio</span>
              <TimeField
                label={`Inicio de la franja ${index + 1}`}
                name="startTime"
                required
                value={row.startTime}
                onValueChange={(startTime) => changeRow(row.id, { startTime })}
              />
            </div>
            <div className={inputLabel}>
              <span>Fin</span>
              <TimeField
                allowEndOfDay
                label={`Fin de la franja ${index + 1}`}
                name="endTime"
                required
                value={row.endTime}
                onValueChange={(endTime) => changeRow(row.id, { endTime })}
              />
            </div>
            <button
              type="button"
              className="crm-button col-span-2 sm:col-span-1"
              aria-label={`Quitar franja ${index + 1}`}
              onClick={() =>
                setRows((current) => current.filter(({ id }) => id !== row.id))
              }
            >
              <TrashIcon aria-hidden="true" size={18} />
              Quitar
            </button>
          </fieldset>
        ))}
        <button
          type="button"
          className="crm-button"
          disabled={rows.length >= 70}
          onClick={() => {
            const id = nextId.current++;
            setRows((current) => [
              ...current,
              { id, weekday: "MONDAY", startTime: "", endTime: "" },
            ]);
          }}
        >
          <PlusIcon aria-hidden="true" size={18} />
          Agregar franja
        </button>
      </fieldset>
      <button type="submit" className="crm-button primary" disabled={pending}>
        <FloppyDiskIcon aria-hidden="true" size={18} />
        {pending ? "Guardando…" : "Guardar horarios"}
      </button>
      <Feedback result={result} />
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
  const change = (values: Partial<typeof emptyException>) =>
    setDraft((current) => ({ ...current, ...values }));
  const local = (date: string, time: string) =>
    date && time ? `${date}T${time}` : "";

  return (
    <form
      action={submit}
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
            label="Fecha de inicio de la excepción"
            timeZone={timeZone}
            required
            value={draft.startDate}
            onValueChange={(startDate) => change({ startDate })}
          />
          <TimeField
            label="Hora de inicio de la excepción"
            required
            value={draft.startTime}
            onValueChange={(startTime) => change({ startTime })}
          />
        </fieldset>
        <fieldset className="grid min-w-0 content-start gap-2">
          <legend className="mb-1 text-sm font-medium">
            Fin de la excepción
          </legend>
          <DateField
            label="Fecha de fin de la excepción"
            timeZone={timeZone}
            required
            value={draft.endDate}
            onValueChange={(endDate) => change({ endDate })}
          />
          <TimeField
            label="Hora de fin de la excepción"
            required
            value={draft.endTime}
            onValueChange={(endTime) => change({ endTime })}
          />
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
