import { localDateSchema, uuidSchema, type AgendaView } from "@agendoxa/shared";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { SectionHeader } from "@/components/section-header";
import {
  agendaMockEnabled,
  getAgenda,
  getAgendaPermissions,
} from "@/lib/api/agenda";
import { ApiHttpError } from "@/lib/api/http-client";
import { localDate, longDate, readNow, shiftDate } from "./agenda-time";
import { BookingBlock } from "./booking-block";
import AgendaLoading from "./loading";

type Props = PageProps<"/crm/[tenantId]/agenda">;

const panelClass = "rounded-xl border border-border bg-surface p-4 sm:p-6";
const linkClass =
  "press inline-flex min-h-11 items-center rounded-md border px-3 text-sm hover:border-accent";
const first = (value: string | string[] | undefined) =>
  Array.isArray(value) ? value[0] : value;

export default async function AgendaPage({ params, searchParams }: Props) {
  if (!agendaMockEnabled()) notFound();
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
  const resourceId = uuidSchema.safeParse(first(query.resourceId)).data;
  const now = readNow();

  let date: string, agenda: AgendaView, canCreate: boolean;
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
            <div
              role="region"
              aria-label="Turnos por profesional"
              tabIndex={0}
              className="-mx-4 flex snap-x snap-mandatory scroll-px-4 gap-3 overflow-x-auto px-4 pb-2 [color-scheme:light_dark] [scrollbar-color:var(--skeleton)_transparent] [scrollbar-width:thin]"
            >
              {resources.map((resource) => {
                const items = bookings.filter(
                  (booking) => booking.resource.id === resource.id,
                );
                return (
                  <div
                    key={resource.id}
                    className="w-4/5 shrink-0 snap-start sm:w-58 rounded-xl border border-border bg-surface p-3"
                  >
                    <h2
                      id={`agenda-col-${resource.id}`}
                      className="mb-3 font-semibold"
                    >
                      {resource.name}
                    </h2>
                    <ol
                      aria-labelledby={`agenda-col-${resource.id}`}
                      className="space-y-2"
                    >
                      {items.map((booking) => (
                        <li key={booking.id}>
                          <BookingBlock
                            booking={booking}
                            timeZone={timezone}
                            now={now}
                          />
                        </li>
                      ))}
                      {items.length === 0 ? (
                        <li className="text-sm text-muted">Sin turnos.</li>
                      ) : null}
                    </ol>
                  </div>
                );
              })}
            </div>
          </>
        )}
      </div>
    </>
  );
}
