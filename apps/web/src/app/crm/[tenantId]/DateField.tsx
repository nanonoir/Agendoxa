"use client";

import {
  isSameDay,
  parseDate,
  parseTime,
  today,
  type CalendarDate,
  type Time,
} from "@internationalized/date";
import { CalendarBlankIcon } from "@phosphor-icons/react/CalendarBlank";
import { CaretLeftIcon } from "@phosphor-icons/react/CaretLeft";
import { CaretRightIcon } from "@phosphor-icons/react/CaretRight";
import { useContext, useState } from "react";
import { ClockIcon } from "@phosphor-icons/react/dist/ssr/Clock";
import { CrmSelect } from "./CrmSelect";
import {
  Button,
  Calendar,
  CalendarCell,
  CalendarGrid,
  CalendarMonthPicker,
  CalendarYearPicker,
  DateInput,
  DatePicker,
  DatePickerStateContext,
  DateSegment,
  Dialog,
  DialogTrigger,
  Group,
  I18nProvider,
  Popover,
  TimeField as AriaTimeField,
} from "react-aria-components";
import "./date-field.css";

type FieldProps = {
  name?: string;
  id?: string;
  /** ISO date (YYYY-MM-DD) or HH:mm; "" means empty. */
  value?: string;
  defaultValue?: string;
  onValueChange?: (value: string) => void;
  required?: boolean;
  /** Marks the field invalid; the caller shows the message (FieldError). */
  invalid?: boolean;
  disabled?: boolean;
  /** Accessible name; a visible caption is the caller's. */
  label: string;
  describedBy?: string;
};

/** An HH:mm clock text; with `allowEndOfDay`, also 24:00 (a weekly end). */
export function isClockText(text: string, allowEndOfDay = false) {
  return (
    /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(text) ||
    (allowEndOfDay && text === "24:00")
  );
}

function read<T>(parse: (text: string) => T, text: string | undefined) {
  if (!text) return null;
  try {
    return parse(text);
  } catch {
    return null;
  }
}

// The field keeps its own value: typing a year passes through 2, 20 and 202,
// and a controlled caller must not receive (or overwrite) those steps.
function useFieldValue<T>(
  parse: (text: string) => T,
  value: string | undefined,
  defaultValue: string | undefined,
) {
  const [inner, setInner] = useState(() => read(parse, value ?? defaultValue));
  const [seen, setSeen] = useState(value);
  if (value !== seen) {
    setSeen(value);
    if (value !== undefined) setInner(read(parse, value));
  }
  return [inner, setInner] as const;
}

const segments = (
  <DateInput className="crm-date-input">
    {(segment) => (
      <DateSegment segment={segment} className="crm-date-segment" />
    )}
  </DateInput>
);

export function DateField({
  name,
  id,
  value,
  defaultValue,
  onValueChange,
  required,
  invalid,
  disabled,
  label,
  describedBy,
  timeZone,
}: FieldProps & {
  /** Tenant timezone for "today"; the browser's own when omitted. */
  timeZone?: string;
}) {
  const [date, setDate] = useFieldValue<CalendarDate>(
    parseDate,
    value,
    defaultValue,
  );
  const zone = () =>
    timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;

  return (
    <I18nProvider locale="es-AR">
      <DatePicker
        id={id}
        name={name}
        value={date}
        isRequired={required}
        isInvalid={invalid}
        // Native validation would show the browser's English bubble.
        validationBehavior="aria"
        isDisabled={disabled}
        aria-label={label}
        aria-describedby={describedBy}
        granularity="day"
        shouldForceLeadingZeros
        placeholderValue={today(zone())}
        className="crm-date"
        onChange={(next) => {
          setDate(next);
          onValueChange?.(next && next.year >= 1000 ? next.toString() : "");
        }}
      >
        <Group className="crm-date-group">
          {segments}
          <Button className="crm-date-button">
            <CalendarBlankIcon size={20} aria-hidden />
          </Button>
        </Group>
        <Popover
          className="crm-overlay crm-date-popover"
          placement="bottom start"
        >
          <Dialog className="crm-date-dialog">
            <CalendarPanel zone={zone()} />
          </Dialog>
        </Popover>
      </DatePicker>
    </I18nProvider>
  );
}

function CalendarPanel({ zone }: { zone: string }) {
  const state = useContext(DatePickerStateContext);
  const now = today(zone);
  const choose = (next: CalendarDate | null) => {
    state?.setValue(next);
    state?.close();
  };
  return (
    <>
      <Calendar firstDayOfWeek="mon">
        <header className="crm-date-header">
          <Button slot="previous" className="crm-date-button">
            <CaretLeftIcon size={20} aria-hidden />
          </Button>
          <CalendarMonthPicker format="long">
            {(picker) => <Picker {...picker} />}
          </CalendarMonthPicker>
          <CalendarYearPicker>
            {(picker) => <Picker {...picker} />}
          </CalendarYearPicker>
          <Button slot="next" className="crm-date-button">
            <CaretRightIcon size={20} aria-hidden />
          </Button>
        </header>
        <CalendarGrid className="crm-date-grid">
          {(date) => (
            <CalendarCell
              date={date}
              className={
                isSameDay(date, now)
                  ? "crm-date-day crm-date-today"
                  : "crm-date-day"
              }
            />
          )}
        </CalendarGrid>
      </Calendar>
      <div className="crm-date-footer">
        <button
          type="button"
          className="crm-button"
          onClick={() => choose(now)}
        >
          Hoy
        </button>
        <button
          type="button"
          className="crm-button"
          onClick={() => choose(null)}
        >
          Borrar
        </button>
      </div>
    </>
  );
}

function Picker({
  "aria-label": label,
  value,
  onChange,
  items,
}: {
  "aria-label": string;
  value: string | number;
  onChange: (key: number) => void;
  items: { id: number; formatted: string }[];
}) {
  return (
    <CrmSelect
      label={label}
      value={String(value)}
      onValueChange={(key) => onChange(Number(key))}
      options={items.map((item) => ({
        value: String(item.id),
        label: item.formatted,
      }))}
    />
  );
}

export function TimeField({
  name,
  id,
  value,
  defaultValue,
  onValueChange,
  required,
  invalid,
  disabled,
  label,
  describedBy,
  allowEndOfDay = false,
}: FieldProps & { allowEndOfDay?: boolean }) {
  const [time, setTime] = useFieldValue<Time>(parseTime, value, defaultValue);
  const text = allowEndOfDay
    ? (value ?? "")
    : (time?.toString().slice(0, 5) ?? "");
  const quickPick = (
    <DialogTrigger>
      <Button
        className="crm-date-button"
        isDisabled={disabled}
        aria-label={`Elegir hora: ${label}`}
      >
        <ClockIcon size={20} aria-hidden />
      </Button>
      <Popover className="crm-overlay crm-date-popover">
        <Dialog aria-label={label} className="p-3">
          {({ close }) => (
            <TimeOptions
              value={text}
              allowEndOfDay={allowEndOfDay}
              choose={(next) => {
                setTime(read(parseTime, next));
                onValueChange?.(next);
                close();
              }}
            />
          )}
        </Dialog>
      </Popover>
    </DialogTrigger>
  );
  // A weekly end can be 24:00, distinct from 00:00 and outside the Time domain.
  if (allowEndOfDay)
    return (
      <div className="crm-date-group">
        <input
          className="min-w-0 w-full text-base tabular-nums"
          aria-label={label}
          id={id}
          name={name}
          disabled={disabled}
          placeholder="HH:MM"
          // No native pattern/required: the browser would show its English
          // bubble. The form checks the text itself with isClockText.
          aria-required={required || undefined}
          aria-invalid={invalid || undefined}
          aria-describedby={describedBy}
          value={text}
          onChange={(event) => onValueChange?.(event.target.value)}
        />
        {quickPick}
      </div>
    );
  return (
    <I18nProvider locale="es-AR">
      <div className="crm-time">
        <AriaTimeField
          id={id}
          value={time}
          isRequired={required}
          isInvalid={invalid}
          validationBehavior="aria"
          isDisabled={disabled}
          aria-label={label}
          aria-describedby={describedBy}
          granularity="minute"
          hourCycle={24}
          shouldForceLeadingZeros
          className="crm-date"
          onChange={(next) => {
            setTime(next);
            onValueChange?.(next?.toString().slice(0, 5) ?? "");
          }}
        >
          <Group className="crm-date-group">{segments}</Group>
        </AriaTimeField>
        {quickPick}
      </div>
      {/* The library submits HH:mm:ss; callers expect HH:mm. */}
      {name ? (
        <input type="hidden" name={name} value={text} disabled={disabled} />
      ) : null}
    </I18nProvider>
  );
}

function TimeOptions({
  value,
  allowEndOfDay,
  choose,
}: {
  value: string;
  allowEndOfDay: boolean;
  choose: (time: string) => void;
}) {
  const [hour, setHour] = useState(
    /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value) ? value.slice(0, 2) : "09",
  );
  return (
    <div className="grid gap-2 text-sm">
      <p className="font-semibold">Hora</p>
      <div className="grid grid-cols-6 gap-1">
        {Array.from({ length: 24 }, (_, i) => String(i).padStart(2, "0")).map(
          (h) => (
            <button
              key={h}
              type="button"
              aria-pressed={hour === h}
              className="crm-hour"
              onClick={() => setHour(h)}
            >
              {h}
            </button>
          ),
        )}
      </div>
      <p className="font-semibold">Minutos</p>
      <div className="grid grid-cols-4 gap-1">
        {["00", "15", "30", "45"].map((m) => (
          <button
            type="button"
            key={m}
            className="crm-hour"
            onClick={() => choose(`${hour}:${m}`)}
          >
            {hour}:{m}
          </button>
        ))}
      </div>
      {allowEndOfDay && (
        <button
          type="button"
          className="crm-button"
          onClick={() => choose("24:00")}
        >
          Fin del día · 24:00
        </button>
      )}
    </div>
  );
}
