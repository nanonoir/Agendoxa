"use client";

import { useState } from "react";
import { CheckIcon } from "@phosphor-icons/react/dist/ssr/Check";
import { CopyIcon } from "@phosphor-icons/react/dist/ssr/Copy";
import { FloppyDiskIcon } from "@phosphor-icons/react/dist/ssr/FloppyDisk";
import { PlusIcon } from "@phosphor-icons/react/dist/ssr/Plus";
import { TrashIcon } from "@phosphor-icons/react/dist/ssr/Trash";
import { weekdays, type WeeklyRule } from "@/lib/api/calendar-contract.mjs";
import {
  applyToDays,
  cloneDay,
  defaultRange,
  maxRangesPerDay,
  rulesFromSchedule,
  scheduleFromRules,
  validateDay,
  validateSchedule,
  type DaySchedule,
  type WeekSchedule,
  type Weekday,
} from "@/lib/api/weekly-schedule.mjs";
import { CrmAlert, FieldError, fieldProps } from "@/components/crm-alert";
import {
  useFormValidation,
  type FieldErrors,
} from "@/components/use-form-validation";
import { TimeField } from "../../DateField";
import type { CalendarAction } from "./calendar-actions";
import { Feedback, useCalendarAction } from "./calendar-forms";
import { weekdayNames } from "./weekday-names";

const shortNames: Record<Weekday, string> = {
  MONDAY: "Lu",
  TUESDAY: "Ma",
  WEDNESDAY: "Mi",
  THURSDAY: "Ju",
  FRIDAY: "Vi",
  SATURDAY: "Sá",
  SUNDAY: "Do",
};

function DayChips({
  legend,
  selected,
  exclude,
  onChange,
}: {
  legend: string;
  selected: ReadonlySet<Weekday>;
  exclude?: Weekday;
  onChange: (next: Set<Weekday>) => void;
}) {
  const days = weekdays.filter((day) => day !== exclude);
  const toggle = (day: Weekday, on: boolean) => {
    const next = new Set(selected);
    if (on) next.add(day);
    else next.delete(day);
    onChange(next);
  };
  return (
    <fieldset className="min-w-0 space-y-2">
      <legend className="mb-2 text-sm font-medium">{legend}</legend>
      <div className="flex flex-wrap gap-2">
        {days.map((day) => (
          <label key={day} className="crm-choice group relative">
            <input
              type="checkbox"
              aria-label={weekdayNames[day]}
              checked={selected.has(day)}
              onChange={(event) => toggle(day, event.target.checked)}
              className="absolute inset-0 size-full cursor-pointer opacity-0"
            />
            <CheckIcon
              aria-hidden
              size={16}
              className="invisible group-has-checked:visible"
            />
            <span aria-hidden="true">{shortNames[day]}</span>
          </label>
        ))}
      </div>
      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          className="crm-button"
          onClick={() =>
            onChange(
              new Set(weekdays.filter((day) => day !== exclude).slice(0, 5)),
            )
          }
        >
          Lu a Vi
        </button>
        <button
          type="button"
          className="crm-button"
          onClick={() => onChange(new Set(days))}
        >
          Todos
        </button>
        <button
          type="button"
          className="crm-button"
          disabled={selected.size === 0}
          onClick={() => onChange(new Set())}
        >
          Ninguno
        </button>
      </div>
    </fieldset>
  );
}

function DayEditor({
  name,
  day,
  idBase,
  errors,
  onChange,
}: {
  name: string;
  day: DaySchedule;
  /** Prefix of this day's field ids (and of its error keys). */
  idBase: string;
  errors: FieldErrors;
  onChange: (next: DaySchedule) => void;
}) {
  const setRange = (index: number, values: Partial<DaySchedule["ranges"][0]>) =>
    onChange({
      ...day,
      ranges: day.ranges.map((range, position) =>
        position === index ? { ...range, ...values } : range,
      ),
    });
  return (
    <div className="space-y-3">
      <button
        type="button"
        role="switch"
        aria-checked={day.open}
        aria-label={`${name}: ${day.open ? "abierto" : "cerrado"}`}
        className="crm-switch"
        onClick={() =>
          onChange(
            day.open
              ? { ...day, open: false }
              : {
                  open: true,
                  ranges: day.ranges.length
                    ? day.ranges
                    : [{ ...defaultRange }],
                },
          )
        }
      >
        <span className="crm-switch-track" aria-hidden />
        <span className="text-sm">{day.open ? "Abierto" : "Cerrado"}</span>
      </button>
      {day.open && (
        <div className="space-y-3">
          {day.ranges.map((range, index) => {
            const rangeId = `${idBase}-range-${index}`;
            const message = errors[rangeId];
            const described = fieldProps(rangeId, message)["aria-describedby"];
            return (
              <div key={index} className="space-y-1">
                <div className="grid min-w-0 grid-cols-1 items-end gap-2 min-[30rem]:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto]">
                  <div className="grid min-w-0 gap-1 text-sm font-medium">
                    <span aria-hidden="true">
                      {day.ranges.length > 1
                        ? `Desde (franja ${index + 1})`
                        : "Desde"}
                    </span>
                    <TimeField
                      id={rangeId}
                      required
                      invalid={!!message}
                      describedBy={described}
                      label={`${name}, franja ${index + 1}: inicio`}
                      value={range.start}
                      onValueChange={(start) => setRange(index, { start })}
                    />
                  </div>
                  <div className="grid min-w-0 gap-1 text-sm font-medium">
                    <span aria-hidden="true">Hasta</span>
                    <TimeField
                      allowEndOfDay
                      required
                      invalid={!!message}
                      describedBy={described}
                      label={`${name}, franja ${index + 1}: fin`}
                      value={range.end}
                      onValueChange={(end) => setRange(index, { end })}
                    />
                  </div>
                  <button
                    type="button"
                    className="crm-button"
                    aria-label={`Quitar franja ${index + 1} de ${name}`}
                    disabled={day.ranges.length <= 1}
                    onClick={() =>
                      onChange({
                        ...day,
                        ranges: day.ranges.filter(
                          (_, position) => position !== index,
                        ),
                      })
                    }
                  >
                    <TrashIcon aria-hidden="true" size={18} />
                  </button>
                </div>
                <FieldError forId={rangeId}>{message}</FieldError>
              </div>
            );
          })}
          {day.ranges.length < maxRangesPerDay && (
            <button
              type="button"
              className="crm-button"
              onClick={() => {
                const last = day.ranges.at(-1);
                const start = last && last.end < "24:00" ? last.end : "";
                onChange({
                  ...day,
                  ranges: [...day.ranges, { start, end: "" }],
                });
              }}
            >
              <PlusIcon aria-hidden="true" size={18} />
              Agregar segunda franja
            </button>
          )}
        </div>
      )}
      <FieldError forId={`${idBase}-day`}>{errors[`${idBase}-day`]}</FieldError>
    </div>
  );
}

function CopyTo({
  source,
  onCopy,
}: {
  source: Weekday;
  onCopy: (targets: Weekday[]) => void;
}) {
  const [targets, setTargets] = useState<Set<Weekday>>(new Set());
  return (
    <details className="min-w-0 space-y-3">
      <summary className="crm-button w-fit">
        <CopyIcon aria-hidden="true" size={18} />
        Copiar a…
      </summary>
      <div className="space-y-3 rounded-xl border border-border p-3">
        <DayChips
          legend={`Copiar el horario de ${weekdayNames[source]} a`}
          selected={targets}
          exclude={source}
          onChange={setTargets}
        />
        <button
          type="button"
          className="crm-button"
          disabled={targets.size === 0}
          onClick={() => {
            onCopy([...targets]);
            setTargets(new Set());
          }}
        >
          Copiar a los días elegidos
        </button>
      </div>
    </details>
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
  const [week, setWeek] = useState<WeekSchedule>(() =>
    scheduleFromRules(initialRules),
  );
  const [draft, setDraft] = useState<DaySchedule>({
    open: true,
    ranges: [{ ...defaultRange }],
  });
  const [targets, setTargets] = useState<Set<Weekday>>(new Set());
  const [bulkError, setBulkError] = useState<string | null>(null);
  const rules = rulesFromSchedule(week);
  // The schedule lives in state, so its rules (Spanish messages) are checked
  // here; keys are the ids of the fields, in document order.
  const { errors, onSubmit, setErrors } = useFormValidation(() => {
    const { days, form } = validateSchedule(week);
    const found: FieldErrors = {};
    for (const day of weekdays) {
      const result = days[day];
      if (!result) continue;
      result.ranges.forEach((message, index) => {
        if (message) found[`weekly-${day}-range-${index}`] = message;
      });
      if (result.day) found[`weekly-${day}-day`] = result.day;
    }
    if (form) found["weekly-form"] = form;
    return found;
  });
  const clearDays = (days: readonly Weekday[]) =>
    setErrors((current) =>
      Object.fromEntries(
        Object.entries(current).filter(
          ([key]) =>
            key !== "weekly-form" &&
            !days.some((day) => key.startsWith(`weekly-${day}-`)),
        ),
      ),
    );

  const setDay = (day: Weekday, next: DaySchedule) => {
    setWeek((current) => ({ ...current, [day]: next }));
    clearDays([day]);
  };
  const hasErrors = Object.keys(errors).length > 0;

  return (
    <form
      action={submit}
      noValidate
      onSubmit={onSubmit}
      // React Aria fields restore mount values on the reset after an action.
      onResetCapture={(event) => event.preventDefault()}
      className="space-y-4"
    >
      {rules.map((rule, index) => (
        <span key={index} hidden>
          <input type="hidden" name="weekday" value={rule.weekday} />
          <input type="hidden" name="startTime" value={rule.startTime} />
          <input type="hidden" name="endTime" value={rule.endTime} />
        </span>
      ))}
      <fieldset disabled={pending} className="min-w-0 space-y-4">
        <section
          aria-labelledby="bulk-apply"
          className="min-w-0 space-y-3 rounded-xl border border-border p-3"
        >
          <h4 id="bulk-apply" className="text-sm font-semibold">
            Mismo horario para varios días
          </h4>
          <DayEditor
            name="Horario a aplicar"
            day={draft}
            idBase="weekly-draft"
            errors={{}}
            onChange={(next) => {
              setDraft(next);
              setBulkError(null);
            }}
          />
          <DayChips
            legend="Días elegidos"
            selected={targets}
            onChange={(next) => {
              setTargets(next);
              setBulkError(null);
            }}
          />
          <button
            type="button"
            className="crm-button primary"
            aria-describedby={
              fieldProps("weekly-bulk", bulkError ?? undefined)[
                "aria-describedby"
              ]
            }
            onClick={() => {
              const problem = validateDay(draft);
              if (problem.day || problem.ranges.some(Boolean)) {
                setBulkError(
                  problem.day ??
                    problem.ranges.find(Boolean) ??
                    "Revisá el horario.",
                );
                return;
              }
              if (targets.size === 0) {
                setBulkError("Elegí al menos un día.");
                return;
              }
              setWeek((current) => applyToDays(current, draft, [...targets]));
              clearDays([...targets]);
              setTargets(new Set());
              setBulkError(null);
            }}
          >
            Aplicar a días elegidos
          </button>
          <FieldError forId="weekly-bulk">{bulkError ?? undefined}</FieldError>
        </section>

        <ul className="grid min-w-0 gap-3">
          {weekdays.map((day) => (
            <li
              key={day}
              className="min-w-0 space-y-3 rounded-xl border border-border p-3"
            >
              <h4 className="text-sm font-semibold">{weekdayNames[day]}</h4>
              <DayEditor
                name={weekdayNames[day]}
                day={week[day]}
                idBase={`weekly-${day}`}
                errors={errors}
                onChange={(next) => setDay(day, next)}
              />
              {week[day].open && week[day].ranges.length > 0 && (
                <CopyTo
                  source={day}
                  onCopy={(to) => {
                    setWeek((current) =>
                      applyToDays(current, cloneDay(current[day]), to),
                    );
                    clearDays(to);
                  }}
                />
              )}
            </li>
          ))}
        </ul>
      </fieldset>
      {hasErrors && (
        <CrmAlert>
          <p>
            {errors["weekly-form"] ??
              "Revisá los horarios marcados antes de guardar."}
          </p>
        </CrmAlert>
      )}
      <button type="submit" className="crm-button primary" disabled={pending}>
        <FloppyDiskIcon aria-hidden="true" size={18} />
        {pending ? "Guardando…" : "Guardar horarios"}
      </button>
      <Feedback result={result} />
    </form>
  );
}
