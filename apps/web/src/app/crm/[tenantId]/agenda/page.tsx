import {
  localDateSchema,
  uuidSchema,
  type AgendaException,
  type AgendaView,
} from "@agendoxa/shared";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { SectionHeader } from "@/components/section-header";
import {
  agendaEnabled,
  getAgendaCustomCalendarResources,
  getAgenda,
  getAgendaPermissions,
} from "@/lib/api/agenda";
import { ApiHttpError } from "@/lib/api/http-client";
import {
  clock,
  localDate,
  longDate,
  minuteOfDay,
  readNow,
  shiftDate,
} from "./agenda-time";
import { BookingBlock } from "./booking-block";
import AgendaLoading from "./loading";

type Props = PageProps<"/crm/[tenantId]/agenda">;

const PX_PER_MINUTE = 2;
const panelClass = "rounded-xl border border-border bg-surface p-4 sm:p-6";
const linkClass =
  "press inline-flex min-h-11 items-center rounded-md border px-3 text-sm hover:border-accent";
const first = (value: string | string[] | undefined) =>
  Array.isArray(value) ? value[0] : value;

export default async function AgendaPage({ params, searchParams }: Props) {
  if (!agendaEnabled()) notFound();
  const query = await searchParams;
  // A new day or filter shows the skeleton again instead of the old view.
  return (
    <Suspense
      key={`${first(query.date)}:${first(query.resourceId)}`}
      fallback={<AgendaLoading />}
    >
      <AgendaContent params={params} searchParams={searchParams} />
    </Suspense>
  );
}

async function AgendaContent({ params, searchParams }: Props) {
  const { tenantId } = await params;
  const query = await searchParams;
  const requested = localDateSchema.safeParse(first(query.date)).data;
  const resourceId = uuidSchema
    .safeParse(first(query.resourceId))
    .data?.toLowerCase();
  const now = readNow();

  let date: string, agenda: AgendaView, canCreate: boolean;
  let customCalendars: ReadonlySet<string> | undefined;
  try {
    // Today is a date in the tenant timezone, which only the response
    // names: guess UTC and read again in the rare hours where they differ.
    const guess = requested ?? localDate(now, "UTC");
    const [permissions, view] = await Promise.all([
      getAgendaPermissions(tenantId),
      getAgenda(tenantId, { from: guess, to: guess }),
    ]);
    canCreate = permissions.canCreate;
    date = requested ?? localDate(now, view.timezone);
    agenda =
      date === guess
        ? view
        : await getAgenda(tenantId, { from: date, to: date });
    if (resourceId && !agenda.resources.some(({ id }) => id === resourceId)) {
      const selected = await getAgenda(tenantId, {
        from: date,
        to: date,
        resourceIds: [resourceId],
      });
      agenda = {
        ...selected,
        resources: [...agenda.resources, ...selected.resources],
      };
    }
    if (
      agenda.exceptions.some(
        ({ resourceId, kind }) => resourceId === null && kind === "OPENING",
      )
    ) {
      customCalendars = await getAgendaCustomCalendarResources(tenantId).catch(
        () => undefined,
      );
    }
  } catch (error) {
    const status = error instanceof ApiHttpError ? error.status : undefined;
    return (
      <>
        <SectionHeader title="Agenda" />
        <div role="alert" className={panelClass}>
          {status === 401 || status === 403 ? (
            <p>No tenés permiso para ver la agenda de este negocio.</p>
          ) : status === 404 ? (
            <p>No encontramos la agenda de este negocio.</p>
          ) : (
            <form method="get" className="space-y-3">
              <p>No pudimos cargar la agenda.</p>
              {requested ? (
                <input type="hidden" name="date" value={requested} />
              ) : null}
              {resourceId ? (
                <input type="hidden" name="resourceId" value={resourceId} />
              ) : null}
              <button
                type="submit"
                className={`${linkClass} border-border font-medium`}
              >
                Reintentar
              </button>
            </form>
          )}
        </div>
      </>
    );
  }

  const { timezone, bookings } = agenda;
  const today = localDate(now, timezone);
  const base = `/crm/${tenantId}/agenda`;
  const href = (day: string | null, resource: string | undefined) => {
    const search = new URLSearchParams();
    if (day) search.set("date", day);
    if (resource) search.set("resourceId", resource);
    return search.size > 0 ? `${base}?${search}` : base;
  };
  // The filter links need every active professional, so the page reads the
  // whole day and narrows it here instead of with the API's resourceId.
  const resources = agenda.resources.filter(
    ({ id }) => !resourceId || id === resourceId,
  );
  const shown = new Set(resources.map(({ id }) => id));
  const minute = (instant: string | number) =>
    minuteOfDay(instant, date, timezone);
  const appliesTo = (exception: AgendaException, id: string) =>
    exception.resourceId === id ||
    (exception.resourceId === null &&
      (exception.kind === "BLOCK" || customCalendars?.has(id) === false));
  const exceptions = agenda.exceptions.filter((exception) =>
    resources.some(({ id }) => appliesTo(exception, id)),
  );
  const spans = [
    ...bookings.filter(({ resource }) => shown.has(resource.id)),
    ...exceptions,
  ];
  const startHour = Math.min(
    9,
    ...spans.map((span) => Math.floor(minute(span.startAt) / 60)),
  );
  const endHour = Math.max(
    19,
    ...spans.map((span) => Math.ceil(minute(span.endAt) / 60)),
  );
  const y = (instant: string | number) =>
    (minute(instant) - startHour * 60) * PX_PER_MINUTE;
  const place = (span: { startAt: string; endAt: string }) => ({
    top: y(span.startAt),
    height: Math.max(y(span.endAt) - y(span.startAt), 16),
  });
  const body = {
    height: (endHour - startHour) * 60 * PX_PER_MINUTE,
    backgroundImage: `repeating-linear-gradient(to bottom, var(--color-border) 0 1px, transparent 1px ${60 * PX_PER_MINUTE}px)`,
  };
  // "Now" only on today's agenda and inside the drawn hours.
  const nowY = date === today ? y(now) : -1;
  const showNow = nowY > 0 && nowY < body.height;

  return (
    <>
      <SectionHeader
        title="Agenda"
        description={`${longDate(date)}${date === today ? ", hoy" : ""}`}
      />
      <div className="animate-enter space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <nav aria-label="Día" className="flex flex-wrap gap-2">
            <Link
              href={href(shiftDate(date, -1), resourceId)}
              className={`${linkClass} border-border`}
            >
              Día anterior
            </Link>
            <Link
              href={href(null, resourceId)}
              aria-current={date === today ? "date" : undefined}
              className={`${linkClass} ${date === today ? "border-accent font-semibold" : "border-border"}`}
            >
              Hoy
            </Link>
            <Link
              href={href(shiftDate(date, 1), resourceId)}
              className={`${linkClass} border-border`}
            >
              Día siguiente
            </Link>
          </nav>
          {canCreate ? (
            <div className="flex flex-col items-end gap-1">
              <button
                type="button"
                aria-disabled="true"
                aria-describedby="new-booking-note"
                className="min-h-11 cursor-not-allowed rounded-md bg-accent px-4 text-sm font-semibold text-background opacity-60"
              >
                Nuevo turno
              </button>
              <p id="new-booking-note" className="text-xs text-muted">
                Disponible con OPE-02
              </p>
            </div>
          ) : null}
        </div>

        {agenda.resources.length > 1 ? (
          <nav aria-label="Profesionales" className="flex flex-wrap gap-2">
            {[{ id: undefined, name: "Todos" }, ...agenda.resources].map(
              (resource) => {
                const active = resource.id === resourceId;
                return (
                  <Link
                    key={resource.id ?? "all"}
                    href={href(requested ?? null, resource.id)}
                    aria-current={active ? "page" : undefined}
                    className={`${linkClass} ${active ? "border-accent font-semibold" : "border-border text-muted"}`}
                  >
                    {resource.name}
                  </Link>
                );
              },
            )}
          </nav>
        ) : null}

        {resources.length === 0 ? (
          <p className={`${panelClass} text-muted`}>
            No hay profesionales activos para mostrar.
          </p>
        ) : (
          <>
            {bookings.some(({ resource }) => shown.has(resource.id)) ? null : (
              <p className="text-sm text-muted">No hay turnos para este día.</p>
            )}
            {/* The hour axis sticks to the left edge; columns snap right
                after it (axis 4rem incl. the bleed, plus the gap). */}
            <div
              role="region"
              aria-label="Turnos por profesional"
              tabIndex={0}
              className="-mx-4 flex snap-x snap-mandatory scroll-pl-19 gap-3 overflow-x-auto px-4 pb-2 [color-scheme:light_dark] [scrollbar-color:var(--skeleton)_transparent] [scrollbar-width:thin]"
            >
              <div
                aria-hidden="true"
                className="sticky -left-4 z-20 -ml-4 w-16 shrink-0 bg-background pl-4"
              >
                <div className="mt-px h-12" />
                <div className="relative" style={{ height: body.height }}>
                  {Array.from(
                    { length: endHour - startHour },
                    (_, index) => startHour + index,
                  ).map((hour) => (
                    <span
                      key={hour}
                      className="absolute -translate-y-1/2 font-mono text-xs text-muted"
                      style={{ top: (hour - startHour) * 60 * PX_PER_MINUTE }}
                    >
                      {String(hour).padStart(2, "0")}:00
                    </span>
                  ))}
                  {showNow ? (
                    <span
                      className="absolute z-10 -translate-y-1/2 rounded-sm bg-accent px-1 font-mono text-xs font-medium text-background"
                      style={{ top: nowY }}
                    >
                      {clock(now, timezone)}
                    </span>
                  ) : null}
                </div>
              </div>
              {resources.map((resource) => (
                <div
                  key={resource.id}
                  className="w-[calc((100%-3.75rem)*0.8)] relative shrink-0 snap-start overflow-hidden rounded-xl border border-border bg-surface sm:w-54"
                >
                  <h2
                    id={`agenda-col-${resource.id}`}
                    className="flex h-12 items-center border-b border-border px-3 font-semibold"
                  >
                    {resource.name}
                  </h2>
                  <ol
                    aria-labelledby={`agenda-col-${resource.id}`}
                    className="relative"
                    style={body}
                  >
                    {[
                      ...exceptions.filter((item) =>
                        appliesTo(item, resource.id),
                      ),
                      ...bookings.filter(
                        (item) => item.resource.id === resource.id,
                      ),
                    ]
                      .sort((a, b) => a.startAt.localeCompare(b.startAt))
                      .map((item) => (
                        <li
                          key={item.id}
                          className={`absolute ${"kind" in item ? "inset-x-0" : "inset-x-1 z-10"}`}
                          style={place(item)}
                        >
                          {"kind" in item ? (
                            <ExceptionBand
                              exception={item}
                              timeZone={timezone}
                            />
                          ) : (
                            <BookingBlock
                              booking={item}
                              timeZone={timezone}
                              now={now}
                            />
                          )}
                        </li>
                      ))}
                  </ol>
                  {showNow ? (
                    <div
                      aria-hidden="true"
                      className="absolute inset-x-0 z-20 h-0.5 -translate-y-1/2 bg-accent"
                      style={{ top: 48 + nowY }}
                    />
                  ) : null}
                </div>
              ))}
            </div>
          </>
        )}
      </div>
    </>
  );
}

// A block (closed time, hatched) or an extra opening (dotted edge). The kind
// is written, so neither depends on color; tenant-wide ones say so.
function ExceptionBand({
  exception,
  timeZone,
}: {
  exception: AgendaException;
  timeZone: string;
}) {
  const block = exception.kind === "BLOCK";
  return (
    <div
      data-band
      className={`h-full overflow-hidden px-2 py-1 text-xs leading-4 text-muted ${
        block ? "" : "border-y border-dotted border-muted"
      }`}
      style={
        block
          ? {
              backgroundImage:
                "repeating-linear-gradient(135deg, var(--color-border) 0 2px, transparent 2px 8px)",
            }
          : undefined
      }
    >
      <p className="truncate">
        <span className="font-semibold text-foreground">
          {block ? "Bloqueo" : "Apertura extra"}
        </span>{" "}
        <span className="font-mono">
          {clock(exception.startAt, timeZone)}–
          {clock(exception.endAt, timeZone)}
        </span>
      </p>
      <p className="truncate">
        {[
          exception.resourceId === null ? "Todo el negocio" : null,
          exception.reason,
        ]
          .filter(Boolean)
          .join(": ")}
      </p>
    </div>
  );
}
