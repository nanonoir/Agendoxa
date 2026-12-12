import type { BookingStatus, BookingSummary } from "@agendoxa/shared";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { SectionHeader } from "@/components/section-header";
import { StatusChip, statusLabel } from "@/components/status-chip";
import {
  bookingsEnabled,
  getBookingPermissions,
  getBookingTimezone,
  listBookings,
} from "@/lib/api/bookings";
import { bookingNameTone, bookingTones } from "../booking-tone";
import { formatCustomerName } from "../customers/customer-copy";
import { toCalendarInstant } from "../settings/calendars/calendar-dates";
import { bookingDay, bookingTimes } from "./booking-copy";
import { BookingFailureNotice } from "./booking-failure";
import {
  BOOKING_STATUSES,
  bookingsHref,
  hasNarrowingFilters,
  invalidRange,
  readBookingFilters,
  type BookingFilters,
} from "./booking-filters.mjs";
import BookingsLoading from "./loading";

type Props = PageProps<"/crm/[tenantId]/bookings">;

const panelClass = "rounded-xl border border-border bg-surface p-4 sm:p-6";
const fieldClass =
  "min-h-11 w-full rounded-[10px] border border-input bg-background px-3 text-sm font-normal text-foreground [color-scheme:light_dark]";
const linkClass =
  "press inline-flex min-h-11 items-center justify-center rounded-[10px] border border-input bg-surface px-4 text-sm font-medium text-foreground hover:border-accent";
const description =
  "Todas las reservas del negocio, también las canceladas y vencidas. Horarios en la zona del negocio.";

export default async function BookingsPage({ params, searchParams }: Props) {
  if (!bookingsEnabled()) notFound();
  // New filters or a new page show the skeleton instead of the old list.
  const key = JSON.stringify(await searchParams);
  return (
    <Suspense key={key} fallback={<BookingsLoading />}>
      <BookingsContent params={params} searchParams={searchParams} />
    </Suspense>
  );
}

async function BookingsContent({ params, searchParams }: Props) {
  const { tenantId } = await params;
  const filters = readBookingFilters(await searchParams);
  const base = `/crm/${tenantId}/bookings`;
  const firstPage = bookingsHref(base, filters);
  const clearHref = bookingsHref(base, { limit: filters.limit });
  const zone = await getBookingTimezone(tenantId);
  if (!zone.ok)
    return (
      <>
        <SectionHeader title="Reservas" description={description} />
        <BookingFailureNotice
          failure={zone.failure}
          subject="las reservas de este negocio"
          notFound="No encontramos las reservas de este negocio."
          retryHref={bookingsHref(base, filters, filters.cursor)}
        />
      </>
    );
  const timeZone = zone.value;
  const midnight = (date: string | undefined) =>
    (date && toCalendarInstant(`${date}T00:00`, timeZone, true)) || undefined;
  const [result, permissions] = await Promise.all([
    invalidRange(filters)
      ? null
      : listBookings(tenantId, {
          ...filters,
          from: midnight(filters.from),
          to: midnight(filters.to),
        }),
    getBookingPermissions(tenantId),
  ]);
  // Usability only: the API checks bookings.create again (API-DM-08).
  const canCreate = permissions.ok && permissions.value.canCreate;

  let body: React.ReactNode;
  if (!result) {
    body = (
      <div role="alert" className={`${panelClass} space-y-3`}>
        <p>La fecha «Antes del» tiene que ser posterior a «Desde».</p>
        <Link href={clearHref} className={linkClass}>
          Limpiar filtros
        </Link>
      </div>
    );
  } else if (!result.ok && result.failure.kind === "validation") {
    // A cursor from other filters or an old page: start these filters over.
    body = (
      <div role="alert" className={`${panelClass} space-y-3`}>
        <p>Esta página de resultados ya no es válida para estos filtros.</p>
        <Link href={firstPage} className={linkClass}>
          Ver la primera página
        </Link>
      </div>
    );
  } else if (!result.ok) {
    body = (
      <BookingFailureNotice
        failure={result.failure}
        subject="las reservas de este negocio"
        notFound="No encontramos las reservas de este negocio."
        retryHref={bookingsHref(base, filters, filters.cursor)}
      />
    );
  } else if (result.value.items.length === 0) {
    body = (
      <div className={`${panelClass} space-y-3`}>
        <p className="text-muted">
          {hasNarrowingFilters(filters)
            ? "No hay reservas con estos filtros."
            : "Todavía no hay reservas en este negocio."}
        </p>
        {hasNarrowingFilters(filters) ? (
          <Link href={clearHref} className={linkClass}>
            Limpiar filtros
          </Link>
        ) : null}
      </div>
    );
  } else {
    const { items, nextCursor } = result.value;
    body = (
      <section aria-labelledby="bookings-results" className="space-y-3">
        <h2 id="bookings-results" className="sr-only">
          Resultados
        </h2>
        <BookingCards items={items} base={base} timeZone={timeZone} />
        <BookingTable items={items} base={base} timeZone={timeZone} />
        {filters.cursor || nextCursor ? (
          <nav
            aria-label="Páginas de reservas"
            className="flex flex-wrap justify-between gap-2"
          >
            {filters.cursor ? (
              <Link href={firstPage} className={linkClass}>
                Volver al inicio
              </Link>
            ) : (
              <span />
            )}
            {nextCursor ? (
              <Link
                href={bookingsHref(base, filters, nextCursor)}
                className={linkClass}
              >
                Ver más
              </Link>
            ) : null}
          </nav>
        ) : null}
      </section>
    );
  }

  // data-crm-wide: the CRM layout gives the list the full width from lg.
  return (
    <div data-crm-wide className="flex flex-col gap-6 max-md:pb-16">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <SectionHeader title="Reservas" description={description} />
        {canCreate ? (
          // Floats over the bottom bar below md; inline in the header from md.
          <Link
            href={`${base}/new`}
            className="press fixed right-4 bottom-[calc(4.75rem+env(safe-area-inset-bottom))] z-20 inline-flex h-13 items-center gap-2 rounded-full bg-accent px-5 font-semibold text-background shadow-lg shadow-black/40 md:static md:h-11 md:rounded-[10px] md:px-4 md:text-sm md:shadow-none"
          >
            <svg
              aria-hidden="true"
              viewBox="0 0 24 24"
              width="18"
              height="18"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
            >
              <path d="M12 5v14M5 12h14" />
            </svg>
            Nuevo turno
          </Link>
        ) : null}
      </div>
      <div className="animate-enter flex flex-col gap-5">
        <FilterForm filters={filters} base={base} clearHref={clearHref} />
        {body}
      </div>
    </div>
  );
}

// A GET form: submitting it builds a new URL without the cursor, so a
// changed filter always starts from the first page.
function FilterForm({
  filters,
  base,
  clearHref,
}: {
  filters: BookingFilters;
  base: string;
  clearHref: string;
}) {
  return (
    <form
      method="get"
      action={base}
      aria-label="Filtros de reservas"
      className={`${panelClass} flex flex-col gap-5`}
    >
      <fieldset>
        <legend className="mb-2 text-sm font-medium text-muted">Estado</legend>
        <div className="flex flex-wrap gap-2">
          {BOOKING_STATUSES.map((status) => (
            <label
              key={status}
              className="inline-flex min-h-11 cursor-pointer items-center gap-2 rounded-full border border-input bg-background px-4 text-sm text-muted hover:text-foreground has-checked:border-accent has-checked:bg-accent/12 has-checked:font-semibold has-checked:text-foreground"
            >
              <input
                type="checkbox"
                name="status"
                value={status}
                defaultChecked={filters.status.includes(status)}
                className="size-4 accent-accent"
              />
              {statusLabel(status as BookingStatus)}
            </label>
          ))}
        </div>
      </fieldset>
      {/* Dates, order and actions share one row from sm; the actions sit
          on the fields' line, below the labels. */}
      <div className="grid gap-4 sm:flex sm:flex-wrap sm:items-start">
        <label className="flex flex-col gap-1.5 text-sm font-medium text-muted sm:w-44">
          Desde
          <input
            type="date"
            name="from"
            defaultValue={filters.from}
            className={fieldClass}
          />
        </label>
        <label className="flex flex-col gap-1.5 text-sm font-medium text-muted sm:w-44">
          Antes del
          <input
            type="date"
            name="to"
            defaultValue={filters.to}
            aria-describedby="bookings-to-note"
            className={fieldClass}
          />
          <span
            id="bookings-to-note"
            className="text-xs font-normal text-muted"
          >
            Ese día no se incluye.
          </span>
        </label>
        <label className="flex flex-col gap-1.5 text-sm font-medium text-muted sm:w-56">
          Orden
          <select
            name="sort"
            defaultValue={filters.sort}
            className={fieldClass}
          >
            <option value="startAt">Más antiguas primero</option>
            <option value="-startAt">Más recientes primero</option>
          </select>
        </label>
        <div className="flex flex-wrap gap-2 sm:mt-[26px]">
          <button
            type="submit"
            className="press min-h-11 rounded-[10px] bg-accent px-5 text-sm font-semibold text-background"
          >
            Aplicar
          </button>
          {hasNarrowingFilters(filters) || filters.sort === "-startAt" ? (
            <Link href={clearHref} className={linkClass}>
              Limpiar filtros
            </Link>
          ) : null}
        </div>
      </div>
      {filters.customerId ? (
        <p className="flex flex-wrap items-center gap-2 text-sm">
          <input type="hidden" name="customerId" value={filters.customerId} />
          Solo las reservas de un cliente.
          <Link
            href={bookingsHref(base, { ...filters, customerId: undefined })}
            className="font-medium underline underline-offset-4"
          >
            Ver las de todos
          </Link>
        </p>
      ) : null}
      {filters.limit ? (
        <input type="hidden" name="limit" value={filters.limit} />
      ) : null}
    </form>
  );
}

const who = (booking: BookingSummary) =>
  formatCustomerName(booking.customer.fullName);

function Attendee({ booking }: { booking: BookingSummary }) {
  return booking.attendeeName ? (
    <span className="block text-xs text-muted">
      Asiste: {booking.attendeeName}
    </span>
  ) : null;
}

// Mobile: one card per booking, the whole card links to its detail.
function BookingCards({
  items,
  base,
  timeZone,
}: {
  items: BookingSummary[];
  base: string;
  timeZone: string;
}) {
  return (
    // Tinted by status over a surface, as in the agenda.
    <ul className="space-y-2 md:hidden">
      {items.map((booking) => (
        <li key={booking.id} className="rounded-xl bg-surface">
          <Link
            href={`${base}/${booking.id}`}
            className={`press block space-y-1.5 rounded-xl border p-4 hover:border-accent ${bookingTones[booking.status].card}`}
          >
            <span className="flex items-start justify-between gap-2">
              <span
                className={`font-mono text-sm font-medium ${bookingTones[booking.status].text}`}
              >
                {bookingDay(booking.startAt, timeZone)} ·{" "}
                <span className="whitespace-nowrap">
                  {bookingTimes(booking, timeZone)}
                </span>
              </span>
              <StatusChip status={booking.status} />
            </span>
            <span
              className={`block font-semibold wrap-break-word ${bookingNameTone(booking.status)}`}
            >
              {who(booking)}
            </span>
            <Attendee booking={booking} />
            <span className="block text-sm text-muted wrap-break-word">
              {booking.service.name} · {booking.resource.name}
            </span>
          </Link>
        </li>
      ))}
    </ul>
  );
}

// Desktop: a table; the date and time cell links to the detail.
function BookingTable({
  items,
  base,
  timeZone,
}: {
  items: BookingSummary[];
  base: string;
  timeZone: string;
}) {
  const head =
    "px-4 py-3 text-left text-xs font-medium tracking-wide text-muted uppercase";
  const cell = "px-4 py-3.5 align-middle wrap-break-word";
  return (
    <div className="hidden overflow-hidden rounded-xl border border-border bg-surface md:block">
      <table aria-labelledby="bookings-results" className="w-full text-sm">
        <thead className="border-b border-border bg-bar">
          <tr>
            <th scope="col" className={head}>
              Fecha y hora
            </th>
            <th scope="col" className={head}>
              Cliente
            </th>
            <th scope="col" className={head}>
              Servicio
            </th>
            <th scope="col" className={head}>
              Profesional
            </th>
            <th scope="col" className={head}>
              Estado
            </th>
          </tr>
        </thead>
        <tbody>
          {items.map((booking) => (
            <tr
              key={booking.id}
              className="border-b border-border last:border-0 hover:bg-background/60"
            >
              <td className={cell}>
                <Link
                  href={`${base}/${booking.id}`}
                  className="font-mono font-medium underline-offset-4 hover:underline"
                >
                  {bookingDay(booking.startAt, timeZone)}
                  <span
                    className={`block whitespace-nowrap ${bookingTones[booking.status].text}`}
                  >
                    {bookingTimes(booking, timeZone)}
                  </span>
                </Link>
              </td>
              <td className={cell}>
                <span
                  className={`font-semibold ${bookingNameTone(booking.status)}`}
                >
                  {who(booking)}
                </span>
                <Attendee booking={booking} />
              </td>
              <td className={`${cell} text-muted`}>{booking.service.name}</td>
              <td className={cell}>{booking.resource.name}</td>
              <td className={cell}>
                <StatusChip status={booking.status} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
