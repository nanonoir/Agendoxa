"use client";

import { useActionState, useRef, useState, type ReactNode } from "react";
import { weekdays, type WeeklyRule } from "@/lib/api/calendar-contract.mjs";
import type { CalendarAction, CalendarResult } from "./calendar-actions";

import { weekdayNames } from "./weekday-names";

const buttonPrimary =
  "min-h-11 rounded-md bg-accent px-4 text-sm font-medium text-background disabled:opacity-60";
const buttonSecondary =
  "min-h-11 rounded-md border border-border px-3 text-sm font-medium disabled:opacity-60";
const inputLabel = "grid min-w-0 gap-1 text-sm font-medium";
const input =
  "min-h-11 w-full min-w-0 rounded-md border border-border bg-background px-2 py-1";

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
        className={buttonSecondary}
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
    <form action={submit} className="space-y-3">
      <fieldset disabled={pending} className="space-y-3">
        {rows.length === 0 && (
          <p className="text-sm text-muted">Sin franjas semanales.</p>
        )}
        {rows.map((row, index) => (
          <fieldset
            key={row.id}
            className="grid grid-cols-2 items-end gap-2 rounded-md border border-border p-3 sm:grid-cols-[1fr_1fr_1fr_auto]"
          >
            <legend className="px-1 text-sm text-muted">
              Franja {index + 1}
            </legend>
            <label className={`${inputLabel} col-span-2 sm:col-span-1`}>
              Día
              <select
                name="weekday"
                className={input}
                value={row.weekday}
                onChange={(event) => {
                  const day = weekdays.find(
                    (weekday) => weekday === event.target.value,
                  );
                  if (day) changeRow(row.id, { weekday: day });
                }}
              >
                {weekdays.map((day) => (
                  <option key={day} value={day}>
                    {weekdayNames[day]}
                  </option>
                ))}
              </select>
            </label>
            <label className={inputLabel}>
              Inicio
              <input
                type="time"
                name="startTime"
                className={input}
                required
                value={row.startTime}
                onChange={(event) =>
                  changeRow(row.id, { startTime: event.target.value })
                }
              />
            </label>
            <label className={inputLabel}>
              Fin
              <input
                name="endTime"
                placeholder="HH:MM"
                pattern="(?:[01][0-9]|2[0-3]):[0-5][0-9]|24:00"
                className={input}
                required
                value={row.endTime}
                onChange={(event) =>
                  changeRow(row.id, { endTime: event.target.value })
                }
              />
            </label>
            <button
              type="button"
              className={`${buttonSecondary} col-span-2 sm:col-span-1`}
              aria-label={`Quitar franja ${index + 1}`}
              onClick={() =>
                setRows((current) => current.filter(({ id }) => id !== row.id))
              }
            >
              Quitar
            </button>
          </fieldset>
        ))}
        <button
          type="button"
          className={buttonSecondary}
          disabled={rows.length >= 70}
          onClick={() => {
            const id = nextId.current++;
            setRows((current) => [
              ...current,
              { id, weekday: "MONDAY", startTime: "", endTime: "" },
            ]);
          }}
        >
          Agregar franja
        </button>
      </fieldset>
      <button type="submit" className={buttonPrimary} disabled={pending}>
        {pending ? "Guardando…" : "Guardar horarios"}
      </button>
      <Feedback result={result} />
    </form>
  );
}

export function ExceptionEditor({ action }: { action: CalendarAction }) {
  const [draft, setDraft] = useState({
    kind: "BLOCK",
    start: "",
    end: "",
    reason: "",
  });
  const [result, submit, pending] = useCalendarAction(
    async (previous, values) => {
      const next = await action(previous, values);
      if (next.kind === "success") {
        setDraft({ kind: "BLOCK", start: "", end: "", reason: "" });
      }
      return next;
    },
  );

  return (
    <form action={submit} className="space-y-3 border-t border-border pt-4">
      <fieldset disabled={pending} className="grid gap-3 sm:grid-cols-2">
        <legend className="mb-3 text-sm font-semibold">Nueva excepción</legend>
        <label className={`${inputLabel} sm:col-span-2`}>
          Tipo
          <select
            name="kind"
            className={input}
            value={draft.kind}
            onChange={(event) =>
              setDraft({ ...draft, kind: event.target.value })
            }
          >
            <option value="BLOCK">Bloqueo</option>
            <option value="OPENING">Apertura extraordinaria</option>
          </select>
        </label>
        <label className={inputLabel}>
          Inicio de la excepción
          <input
            name="start"
            type="datetime-local"
            className={input}
            required
            value={draft.start}
            onChange={(event) =>
              setDraft({ ...draft, start: event.target.value })
            }
          />
        </label>
        <label className={inputLabel}>
          Fin de la excepción
          <input
            name="end"
            type="datetime-local"
            className={input}
            required
            value={draft.end}
            onChange={(event) =>
              setDraft({ ...draft, end: event.target.value })
            }
          />
        </label>
        <label className={`${inputLabel} sm:col-span-2`}>
          Motivo (opcional)
          <input
            name="reason"
            className={input}
            maxLength={500}
            value={draft.reason}
            onChange={(event) =>
              setDraft({ ...draft, reason: event.target.value })
            }
          />
        </label>
      </fieldset>
      <button type="submit" className={buttonPrimary} disabled={pending}>
        {pending ? "Guardando…" : "Guardar excepción"}
      </button>
      <Feedback result={result} />
    </form>
  );
}
