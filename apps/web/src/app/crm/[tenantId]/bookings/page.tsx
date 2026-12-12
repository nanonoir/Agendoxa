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
  "min-h-11 rounded-md border border-border bg-background px-3 text-sm text-foreground [color-scheme:light_dark]";
const linkClass =
  "press inline-flex min-h-11 items-center rounded-md border border-border bg-background px-3 text-sm font-medium text-foreground hover:border-accent";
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

  return (
    <>
      <SectionHeader title="Reservas" description={description} />
      {canCreate ? (
        <Link
          href={`${base}/new`}
          className="press inline-flex min-h-11 items-center self-start rounded-md bg-accent px-4 text-sm font-semibold text-background"
        >
          Nuevo turno
        </Link>
      ) : null}
      <div className="animate-enter space-y-4">
        <FilterForm filters={filters} base={base} clearHref={clearHref} />
        {body}
      </div>
    </>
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
      className={`${panelClass} space-y-4`}
    >
      <fieldset>
        <legend className="mb-2 text-sm font-medium">Estado</legend>
        <div className="flex flex-wrap gap-2">
          {BOOKING_STATUSES.map((status) => (
            <label
              key={status}
              className="inline-flex min-h-11 cursor-pointer items-center gap-2 rounded-md border border-border bg-background px-3 text-sm has-checked:border-accent has-checked:font-semibold"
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
      <div className="grid gap-3 sm:grid-cols-3">
        <label className="flex flex-col gap-1 text-sm font-medium">
          Desde
          <input
            type="date"
            name="from"
            defaultValue={filters.from}
            className={fieldClass}
          />
        </label>
        <label className="flex flex-col gap-1 text-sm font-medium">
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
        <label className="flex flex-col gap-1 text-sm font-medium">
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
      <div className="flex flex-wrap gap-2">
        <button
          type="submit"
          className="press min-h-11 rounded-md bg-accent px-4 text-sm font-semibold text-background"
        >
          Aplicar
        </button>
        {hasNarrowingFilters(filters) || filters.sort === "-startAt" ? (
          <Link href={clearHref} className={linkClass}>
            Limpiar filtros
          </Link>
        ) : null}
      </div>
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
    <ul className="space-y-2 md:hidden">
      {items.map((booking) => (
        <li key={booking.id}>
          <Link
            href={`${base}/${booking.id}`}
            className="press block space-y-1 rounded-lg border border-border bg-surface p-4 hover:border-accent"
          >
            <span className="flex items-start justify-between gap-2">
              <span className="font-mono text-sm">
                {bookingDay(booking.startAt, timeZone)} ·{" "}
                <span className="whitespace-nowrap">
                  {bookingTimes(booking, timeZone)}
                </span>
              </span>
              <StatusChip status={booking.status} />
            </span>
            <span className="block font-semibold wrap-break-word">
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
  const head = "px-3 py-2 text-left text-xs font-medium text-muted";
  const cell = "px-3 py-3 align-top wrap-break-word";
  return (
    <table
      aria-labelledby="bookings-results"
      className="hidden w-full overflow-hidden rounded-xl border border-border bg-surface text-sm md:table"
    >
      <thead className="border-b border-border">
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
            className="border-b border-border last:border-0 hover:bg-background"
          >
            <td className={cell}>
              <Link
                href={`${base}/${booking.id}`}
                className="font-mono font-medium underline-offset-4 hover:underline"
              >
                {bookingDay(booking.startAt, timeZone)}
                <span className="block whitespace-nowrap">
                  {bookingTimes(booking, timeZone)}
                </span>
              </Link>
            </td>
            <td className={cell}>
              {who(booking)}
              <Attendee booking={booking} />
            </td>
            <td className={cell}>{booking.service.name}</td>
            <td className={cell}>{booking.resource.name}</td>
            <td className={cell}>
              <StatusChip status={booking.status} />
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
