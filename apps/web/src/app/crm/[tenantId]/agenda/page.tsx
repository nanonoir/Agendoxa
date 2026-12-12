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
import { bookingsEnabled } from "@/lib/api/bookings";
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
  "press inline-flex min-h-11 min-w-11 items-center justify-center gap-1.5 rounded-[10px] border bg-surface px-3 text-sm hover:border-accent";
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
  // From lg each column is a timeline; these variables size and place it.
  // Below lg the same list flows as cards and ignores them.
  const bodyHeight = (endHour - startHour) * 60 * PX_PER_MINUTE;
  const body = {
    "--agenda-h": `${bodyHeight}px`,
    "--agenda-lines": `repeating-linear-gradient(to bottom, var(--color-border) 0 1px, transparent 1px ${60 * PX_PER_MINUTE}px)`,
  } as React.CSSProperties;
  const placeVars = (span: { startAt: string; endAt: string }) => {
    const { top, height } = place(span);
    return {
      "--agenda-top": `${top}px`,
      "--agenda-h": `${height}px`,
    } as React.CSSProperties;
  };
  // "Now" only on today's agenda and inside the drawn hours.
  const nowY = date === today ? y(now) : -1;
  const showNow = nowY > 0 && nowY < bodyHeight;
  const visible = bookings.filter(({ resource }) => shown.has(resource.id));
  const counters = [
    { label: "Confirmados", status: "CONFIRMED", dot: "bg-status-confirmed" },
    {
      label: "Pago en revisión",
      status: "PENDING_PAYMENT_REVIEW",
      dot: "bg-status-review",
    },
    { label: "Retenido", status: "HOLD", dot: "bg-status-hold" },
  ] as const;

  // No animate-enter on this wrapper: a transformed ancestor would anchor
  // the floating "Nuevo turno" to it instead of the viewport.
  return (
    <div data-crm-wide className="flex flex-col gap-6 max-lg:pb-16">
      <div className="flex flex-col gap-5 lg:flex-row lg:items-end lg:justify-between">
        <div className="flex flex-wrap items-end gap-x-8 gap-y-4">
          <SectionHeader
            title="Agenda"
            description={`${longDate(date)}${date === today ? ", hoy" : ""}`}
          />
          <nav aria-label="Día" className="flex gap-2">
            <Link
              href={href(shiftDate(date, -1), resourceId)}
              className={`${linkClass} border-border`}
            >
              <Chevron d="M15 6l-6 6 6 6" />
              <span className="max-sm:sr-only">Día anterior</span>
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
              <span className="max-sm:sr-only">Día siguiente</span>
              <Chevron d="M9 6l6 6-6 6" />
            </Link>
          </nav>
        </div>
        <div className="flex flex-wrap items-center gap-6">
          <dl className="grid flex-1 grid-cols-3 gap-2 lg:flex lg:flex-none lg:gap-6">
            {counters.map((counter) => (
              <div
                key={counter.status}
                className="flex flex-col-reverse gap-1 rounded-xl border border-border bg-surface p-3 lg:border-0 lg:bg-transparent lg:p-0"
              >
                <dt className="flex items-center gap-1.5 text-xs text-muted">
                  <span
                    aria-hidden="true"
                    className={`size-2 rounded-full ${counter.dot}`}
                  />
                  {counter.label}
                </dt>
                <dd className="font-mono text-2xl leading-none font-medium text-foreground">
                  {
                    visible.filter(({ status }) => status === counter.status)
                      .length
                  }
                </dd>
              </div>
            ))}
          </dl>
          {canCreate && bookingsEnabled() ? (
            // Floats over the bottom bar below lg; inline in the header from lg.
            <Link
              href={`/crm/${tenantId}/bookings/new`}
              className="press fixed right-4 bottom-[calc(4.75rem+env(safe-area-inset-bottom))] z-20 inline-flex h-13 items-center gap-2 rounded-full bg-accent px-5 font-semibold text-background shadow-lg shadow-black/40 lg:static lg:h-11 lg:rounded-[10px] lg:px-4 lg:text-sm lg:shadow-none"
            >
              <Chevron d="M12 5v14M5 12h14" />
              Nuevo turno
            </Link>
          ) : null}
        </div>
      </div>

      {agenda.resources.length > 1 ? (
        <nav aria-label="Profesionales">
          <ul className="inline-flex max-w-full flex-wrap gap-1 rounded-xl border border-border bg-surface p-1">
            {[{ id: undefined, name: "Todos" }, ...agenda.resources].map(
              (resource) => {
                const active = resource.id === resourceId;
                return (
                  <li key={resource.id ?? "all"}>
                    <Link
                      href={href(requested ?? null, resource.id)}
                      aria-current={active ? "page" : undefined}
                      className={`press inline-flex min-h-11 min-w-11 items-center justify-center rounded-lg px-4 text-sm ${active ? "bg-border font-semibold text-foreground" : "text-muted hover:text-foreground"}`}
                    >
                      {resource.name}
                    </Link>
                  </li>
                );
              },
            )}
          </ul>
        </nav>
      ) : null}

      {resources.length === 0 ? (
        <p className={`${panelClass} text-muted`}>
          No hay profesionales activos para mostrar.
        </p>
      ) : (
        <>
          {visible.length > 0 ? null : (
            <p className="text-sm text-muted">No hay turnos para este día.</p>
          )}
          {/* Below lg: one card per professional, stacked. From lg: the
              hour axis and one equal column per professional. */}
          <div
            role="region"
            aria-label="Turnos por profesional"
            tabIndex={0}
            className="animate-enter flex flex-col gap-4 lg:grid lg:gap-3 lg:overflow-x-auto lg:pb-2 lg:[grid-template-columns:4rem_repeat(var(--agenda-cols),minmax(12rem,1fr))]"
            style={{ "--agenda-cols": resources.length } as React.CSSProperties}
          >
            <div
              aria-hidden="true"
              className="sticky left-0 z-20 hidden bg-background lg:block"
            >
              <div className="mt-px h-14" />
              <div className="relative" style={{ height: bodyHeight }}>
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
            {resources.map((resource) => {
              const items = [
                ...exceptions.filter((item) => appliesTo(item, resource.id)),
                ...visible.filter((item) => item.resource.id === resource.id),
              ].sort((a, b) => a.startAt.localeCompare(b.startAt));
              const count = items.filter((item) => !("kind" in item)).length;
              return (
                <section
                  key={resource.id}
                  className="relative min-w-0 overflow-hidden rounded-xl border border-border bg-surface"
                >
                  <h2 className="flex h-14 items-center gap-3 border-b border-border px-4">
                    <span
                      aria-hidden="true"
                      className="grid size-8 shrink-0 place-items-center rounded-full bg-border text-sm font-semibold text-foreground"
                    >
                      {resource.name.charAt(0).toUpperCase()}
                    </span>
                    <span
                      id={`agenda-col-${resource.id}`}
                      className="min-w-0 truncate font-semibold"
                    >
                      {resource.name}
                    </span>
                    <span className="ml-auto shrink-0 text-xs font-normal text-muted">
                      {count} {count === 1 ? "turno" : "turnos"}
                    </span>
                  </h2>
                  <ol
                    aria-labelledby={`agenda-col-${resource.id}`}
                    className="flex flex-col gap-2 p-3 lg:relative lg:block lg:h-(--agenda-h) lg:p-0 lg:[background-image:var(--agenda-lines)]"
                    style={body}
                  >
                    {items.map((item) => (
                      <li
                        key={item.id}
                        className={`lg:absolute lg:top-(--agenda-top) lg:h-(--agenda-h) ${"kind" in item ? "lg:inset-x-0" : "lg:inset-x-1.5 lg:z-10"}`}
                        style={placeVars(item)}
                      >
                        {"kind" in item ? (
                          <ExceptionBand exception={item} timeZone={timezone} />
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
                      className="absolute inset-x-0 z-20 hidden h-0.5 -translate-y-1/2 bg-accent lg:block"
                      style={{ top: 56 + nowY }}
                    />
                  ) : null}
                </section>
              );
            })}
          </div>
        </>
      )}
    </div>
  );
}

function Chevron({ d }: { d: string }) {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 24 24"
      width="18"
      height="18"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d={d} />
    </svg>
  );
}

// A block (closed time, hatched) or an extra opening (dashed edge). The kind
// is written, so neither depends on color; tenant-wide ones say so. Below lg
// it lines up with the booking cards, past their hour column.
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
      className={`overflow-hidden rounded-[10px] px-3 py-2 text-xs leading-4 text-muted max-lg:ml-15 lg:h-full lg:rounded-none lg:px-2.5 lg:py-1 ${
        block
          ? "border border-border lg:border-0"
          : "border border-dashed border-muted/60 lg:border-x-0"
      }`}
      style={
        block
          ? {
              backgroundImage:
                "repeating-linear-gradient(135deg, color-mix(in srgb, var(--color-muted) 18%, transparent) 0 2px, transparent 2px 9px)",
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
