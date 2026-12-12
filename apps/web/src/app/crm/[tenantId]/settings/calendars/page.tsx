import Link from "next/link";
import { Suspense } from "react";
import { SectionHeader } from "@/components/section-header";
import { ApiHttpError } from "@/lib/api/http-client";
import {
  getCalendarExceptions,
  getCalendarPermissions,
  getCalendarResources,
  getCalendars,
  getCalendarTimezone,
  getWeeklyRules,
} from "@/lib/api/mock-calendars";
import { updateCalendar } from "./calendar-actions";
import {
  addCalendarDays,
  calendarLocalMinute,
  formatCalendarInstant,
  toCalendarInstant,
} from "./calendar-dates";
import {
  CalendarButton,
  ExceptionEditor,
  WeeklyEditor,
} from "./calendar-forms";
import { weekdayNames } from "./weekday-names";

type Props = PageProps<"/crm/[tenantId]/settings/calendars">;
const panel = "space-y-4 rounded-xl border border-border bg-surface p-4 sm:p-6";

export default function CalendarsPage(props: Props) {
  return (
    <>
      <SectionHeader title="Horarios y calendarios" />
      <Suspense
        fallback={
          <p role="status" className="text-muted">
            Cargando calendarios…
          </p>
        }
      >
        <CalendarDetails {...props} />
      </Suspense>
    </>
  );
}

async function loadDetails(
  tenantId: string,
  filters: Awaited<Props["searchParams"]>,
) {
  const [calendars, resources, timezone, { canEdit, userId }] =
    await Promise.all([
      getCalendars(tenantId),
      getCalendarResources(tenantId),
      getCalendarTimezone(tenantId),
      getCalendarPermissions(tenantId),
    ]);
  const base = calendars.find(({ scope }) => scope === "TENANT");
  if (!base) throw new Error("Missing tenant calendar");
  const resource = resources.find(({ id }) => id === filters.resource);
  const own =
    resource && calendars.find(({ resourceId }) => resourceId === resource.id);
  const calendar = own ?? base;
  const today = calendarLocalMinute(Date.now(), timezone).slice(0, 10);
  const startDate = typeof filters.from === "string" ? filters.from : today;
  const endDate =
    typeof filters.to === "string"
      ? filters.to
      : (addCalendarDays(today, 29) ?? today);
  const dayAfter = addCalendarDays(endDate, 1);
  const from = toCalendarInstant(`${startDate}T00:00`, timezone, true);
  const to = dayAfter && toCalendarInstant(`${dayAfter}T00:00`, timezone, true);
  const validRange = Boolean(from && to && from < to);
  const [rules, exceptions, tenantExceptions] = await Promise.all([
    getWeeklyRules(tenantId, calendar.id),
    from && to && from < to
      ? getCalendarExceptions(tenantId, calendar.id, from, to)
      : [],
    own && from && to && from < to
      ? getCalendarExceptions(tenantId, base.id, from, to)
      : [],
  ]);
  return {
    resource,
    resources,
    own,
    calendar,
    timezone,
    canEdit,
    userId,
    rules,
    exceptions: [
      ...exceptions,
      ...tenantExceptions.filter(({ kind }) => kind === "BLOCK"),
    ].sort(
      (first, second) => Date.parse(first.startAt) - Date.parse(second.startAt),
    ),
    startDate,
    endDate,
    validRange,
  };
}

async function CalendarDetails({ params, searchParams }: Props) {
  const [{ tenantId }, filters] = await Promise.all([params, searchParams]);
  let details;
  try {
    details = await loadDetails(tenantId, filters);
  } catch (error) {
    const status = error instanceof ApiHttpError ? error.status : undefined;
    if (status === 404)
      return (
        <p role="alert">No encontramos los calendarios de este negocio.</p>
      );
    if (status === 401 || status === 403)
      return <p role="alert">No tenés permiso para consultar horarios.</p>;
    return (
      <form method="get" className="space-y-3">
        <p role="alert">No pudimos cargar los calendarios.</p>
        <button
          type="submit"
          className="min-h-11 rounded-md border border-border px-3 text-sm font-medium"
        >
          Reintentar
        </button>
      </form>
    );
  }

  const {
    resource,
    resources,
    own,
    calendar,
    timezone,
    canEdit,
    userId,
    rules,
    exceptions,
    startDate,
    endDate,
    validRange,
  } = details;
  const inherited = Boolean(resource && !own);
  const canEditSelected = canEdit && !inherited;
  const pathname = `/crm/${tenantId}/settings/calendars`;
  const days = new URLSearchParams({ from: startDate, to: endDate });

  return (
    <>
      <p className="wrap-break-word text-sm text-muted">
        Zona horaria del negocio{" "}
        <strong className="font-medium text-foreground">{timezone}</strong>
      </p>
      <nav
        aria-label="Calendarios disponibles"
        className="flex flex-wrap gap-2"
      >
        <Link
          href={`${pathname}?${days}`}
          aria-current={!resource ? "page" : undefined}
          className="rounded-md border border-border px-3 py-2 text-sm aria-[current=page]:bg-accent aria-[current=page]:text-background"
        >
          Calendario base
        </Link>
        {resources.map((item) => (
          <Link
            key={item.id}
            href={`${pathname}?${days}&resource=${item.id}`}
            aria-current={resource?.id === item.id ? "page" : undefined}
            className="rounded-md border border-border px-3 py-2 text-sm aria-[current=page]:bg-accent aria-[current=page]:text-background"
          >
            {item.name}
          </Link>
        ))}
      </nav>

      <section aria-labelledby="regular-hours" className={panel}>
        <h2 id="regular-hours" className="text-lg font-semibold">
          {resource ? resource.name : "Horarios base"}
        </h2>
        {resource && (
          <p className="text-sm text-muted">
            {inherited ? "Hereda el horario base" : "Usa un calendario propio"}
          </p>
        )}
        {!canEdit && <p className="text-sm text-muted">Solo lectura</p>}
        {canEdit && resource && (
          <CalendarButton
            key={`${resource.id}-${calendar.id}`}
            action={updateCalendar.bind(
              null,
              tenantId,
              userId,
              inherited ? "createCalendar" : "deleteCalendar",
              resource.id,
            )}
          >
            {inherited ? "Crear calendario propio" : "Volver al horario base"}
          </CalendarButton>
        )}
        {canEdit && inherited && (
          <p className="text-sm text-muted">
            El calendario propio empieza vacío y el recurso deja de heredar el
            horario base.
          </p>
        )}
        {canEditSelected ? (
          <WeeklyEditor
            key={calendar.id}
            initialRules={rules}
            action={updateCalendar.bind(
              null,
              tenantId,
              userId,
              "rules",
              calendar.id,
            )}
          />
        ) : rules.length ? (
          <ul className="space-y-1 text-sm">
            {rules.map((rule) => (
              <li key={`${rule.weekday}-${rule.startTime}`}>
                {weekdayNames[rule.weekday]} · {rule.startTime} a {rule.endTime}
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-sm text-muted">Sin franjas semanales.</p>
        )}
      </section>

      <section aria-labelledby="exception-hours" className={panel}>
        <div className="space-y-1">
          <h2 id="exception-hours" className="text-lg font-semibold">
            {inherited
              ? "Excepciones del calendario base"
              : "Bloqueos y aperturas"}
          </h2>
          <p className="text-sm text-muted">
            Los bloqueos tienen prioridad sobre las aperturas.
          </p>
        </div>
        <form method="get" className="flex flex-wrap items-end gap-2">
          {resource && (
            <input type="hidden" name="resource" value={resource.id} />
          )}
          <label className="grid min-w-0 gap-1 text-sm">
            Desde
            <input
              type="date"
              name="from"
              defaultValue={startDate}
              required
              className="min-h-11 min-w-0 rounded-md border border-border bg-background px-2"
            />
          </label>
          <label className="grid min-w-0 gap-1 text-sm">
            Hasta
            <input
              type="date"
              name="to"
              defaultValue={endDate}
              required
              className="min-h-11 min-w-0 rounded-md border border-border bg-background px-2"
            />
          </label>
          <button
            type="submit"
            className="min-h-11 rounded-md border border-border px-3 text-sm font-medium"
          >
            Filtrar
          </button>
        </form>
        {!validRange ? (
          <p role="alert">Ingresá un rango de fechas válido.</p>
        ) : exceptions.length === 0 ? (
          <p className="text-sm text-muted">Sin excepciones en este período.</p>
        ) : (
          <ul className="divide-y divide-border">
            {exceptions.map((item) => (
              <li
                key={item.id}
                className="flex flex-wrap items-start justify-between gap-3 py-3 text-sm"
              >
                <div className="min-w-0">
                  <p className="font-medium">
                    {item.kind === "BLOCK"
                      ? "Bloqueo"
                      : "Apertura extraordinaria"}
                  </p>
                  <p className="text-muted">
                    {formatCalendarInstant(item.startAt, timezone)} a{" "}
                    {formatCalendarInstant(item.endAt, timezone)}
                  </p>
                  {item.reason && (
                    <p className="wrap-break-word">{item.reason}</p>
                  )}
                </div>
                {canEditSelected && item.calendarId === calendar.id && (
                  <CalendarButton
                    action={updateCalendar.bind(
                      null,
                      tenantId,
                      userId,
                      "deleteException",
                      item.id,
                    )}
                  >
                    {item.kind === "BLOCK"
                      ? "Quitar bloqueo"
                      : "Quitar apertura"}
                  </CalendarButton>
                )}
              </li>
            ))}
          </ul>
        )}
        {canEditSelected && (
          <ExceptionEditor
            key={calendar.id}
            action={updateCalendar.bind(
              null,
              tenantId,
              userId,
              "createException",
              calendar.id,
            )}
          />
        )}
      </section>
    </>
  );
}
