import type { BookingStatus, BookingSummary } from "@agendoxa/shared";
import Link from "next/link";
import Image from "next/image";
import { CalendarPlusIcon } from "@phosphor-icons/react/dist/ssr/CalendarPlus";
import { FunnelIcon } from "@phosphor-icons/react/dist/ssr/Funnel";
import { CaretRightIcon } from "@phosphor-icons/react/dist/ssr/CaretRight";
import { CheckIcon } from "@phosphor-icons/react/dist/ssr/Check";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { CrmAlert } from "@/components/crm-alert";
import { SectionHeader } from "@/components/section-header";
import { StatusChip, statusLabel } from "@/components/status-chip";
import {
  bookingsEnabled,
  getBookingPermissions,
  getBookingTimezone,
  listBookings,
} from "@/lib/api/bookings";
import { localDate, readNow, shiftDate } from "../agenda/agenda-time";
import { bookingNameTone, bookingTones } from "../booking-tone";
import { CrmSelect } from "../CrmSelect";
import { DateField } from "../DateField";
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

const panelClass = "crm-panel";
const linkClass = "crm-button";
const description =
  "Incluye turnos cancelados y vencidos. Los horarios corresponden a la zona del negocio.";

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
  const listQuery = bookingsHref("", filters, filters.cursor);
  const clearHref = bookingsHref(base, { limit: filters.limit });
  const zone = await getBookingTimezone(tenantId);
  if (!zone.ok)
    return (
      <>
        <SectionHeader title="Turnos" description={description} />
        <BookingFailureNotice
          failure={zone.failure}
          subject="los turnos de este negocio"
          notFound="No encontramos los turnos de este negocio."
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
      <CrmAlert
        variant="warning"
        actions={
          <Link href={clearHref} className={linkClass}>
            Limpiar filtros
          </Link>
        }
      >
        <p>La fecha «Antes del» tiene que ser posterior a «Desde».</p>
      </CrmAlert>
    );
  } else if (!result.ok && result.failure.kind === "validation") {
    // A cursor from other filters or an old page: start these filters over.
    body = (
      <CrmAlert
        variant="warning"
        actions={
          <Link href={firstPage} className={linkClass}>
            Ver la primera página
          </Link>
        }
      >
        <p>Esta página de resultados ya no es válida para estos filtros.</p>
      </CrmAlert>
    );
  } else if (!result.ok) {
    body = (
      <BookingFailureNotice
        failure={result.failure}
        subject="los turnos de este negocio"
        notFound="No encontramos los turnos de este negocio."
        retryHref={bookingsHref(base, filters, filters.cursor)}
      />
    );
  } else if (result.value.items.length === 0) {
    body = (
      <div
        className={`${panelClass} grid justify-items-center gap-3 text-center`}
      >
        <Image
          src="/doxa-agent/states/doxa-searching.webp"
          width={104}
          height={104}
          alt=""
        />
        <p className="text-muted">
          {hasNarrowingFilters(filters)
            ? "No hay turnos con estos filtros."
            : "Todavía no hay turnos en este negocio."}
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
        <BookingCards
          items={items}
          base={base}
          listQuery={listQuery}
          timeZone={timeZone}
        />
        <BookingTable
          items={items}
          base={base}
          listQuery={listQuery}
          timeZone={timeZone}
        />
        {filters.cursor || nextCursor ? (
          <nav
            aria-label="Páginas de turnos"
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
    <div data-crm-wide className="mx-auto flex w-full max-w-7xl flex-col gap-5">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <SectionHeader title="Turnos" description={description} />
        {canCreate ? (
          // Floats over the bottom bar below md; inline in the header from md.
          <Link
            href={`${base}/new${listQuery}`}
            className="crm-button primary max-sm:w-full"
          >
            <CalendarPlusIcon size={20} aria-hidden />
            Nuevo turno
          </Link>
        ) : null}
      </div>
      <div className="animate-enter flex flex-col gap-5">
        <FilterForm
          filters={filters}
          base={base}
          clearHref={clearHref}
          timeZone={timeZone}
        />
        {body}
      </div>
    </div>
  );
}

// Ranges in tenant time; "to" is the first day left out.
function quickRanges(today: string) {
  const weekday = (new Date(today).getUTCDay() + 6) % 7; // Monday = 0
  const monday = shiftDate(today, -weekday);
  const month = `${today.slice(0, 7)}-01`;
  return [
    { label: "Hoy", from: today, to: shiftDate(today, 1) },
    { label: "Ayer", from: shiftDate(today, -1), to: today },
    { label: "Esta semana", from: monday, to: shiftDate(monday, 7) },
    {
      label: "Este mes",
      from: month,
      to: `${shiftDate(month, 31).slice(0, 7)}-01`,
    },
  ];
}

// A GET form: submitting it builds a new URL without the cursor, so a
// changed filter always starts from the first page.
function FilterForm({
  filters,
  base,
  clearHref,
  timeZone,
}: {
  filters: BookingFilters;
  base: string;
  clearHref: string;
  timeZone: string;
}) {
  return (
    <form
      method="get"
      action={base}
      noValidate
      aria-label="Filtros de turnos"
      className={`${panelClass} flex flex-col gap-5`}
    >
      <fieldset>
        <legend className="mb-2 text-sm font-medium text-muted">Estado</legend>
        <div className="flex flex-wrap gap-2">
          {BOOKING_STATUSES.map((status) => (
            <label key={status} className="crm-choice relative group">
              <input
                type="checkbox"
                name="status"
                value={status}
                defaultChecked={filters.status.includes(status)}
                className="absolute inset-0 size-full cursor-pointer opacity-0"
              />
              <CheckIcon
                aria-hidden
                size={16}
                className="invisible group-has-checked:visible"
              />
              {statusLabel(status as BookingStatus)}
            </label>
          ))}
        </div>
      </fieldset>
      <nav aria-label="Rangos rápidos" className="flex flex-wrap gap-2">
        {quickRanges(localDate(readNow(), timeZone)).map(
          ({ label, from, to }) => (
            <Link
              key={label}
              href={bookingsHref(base, { ...filters, from, to })}
              aria-current={
                filters.from === from && filters.to === to ? "true" : undefined
              }
              className={linkClass}
            >
              {label}
            </Link>
          ),
        )}
      </nav>
      {/* Dates, order and actions share one row from sm; the actions sit
          on the fields' line, below the labels. */}
      <div className="grid gap-4 sm:flex sm:flex-wrap sm:items-start">
        <div className="flex flex-col gap-1.5 text-sm font-medium text-muted sm:w-44">
          <span aria-hidden="true">Desde</span>
          <DateField
            label="Desde"
            name="from"
            defaultValue={filters.from}
            timeZone={timeZone}
          />
        </div>
        <div className="flex flex-col gap-1.5 text-sm font-medium text-muted sm:w-44">
          <span aria-hidden="true">Antes del</span>
          <DateField
            label="Antes del"
            name="to"
            defaultValue={filters.to}
            describedBy="bookings-to-note"
            timeZone={timeZone}
          />
          <span
            id="bookings-to-note"
            className="text-xs font-normal text-muted"
          >
            Ese día no se incluye.
          </span>
        </div>
        <div className="flex flex-col gap-1.5 text-sm font-medium text-muted sm:w-56">
          <span aria-hidden="true">Orden</span>
          <CrmSelect
            label="Orden"
            name="sort"
            defaultValue={filters.sort}
            options={[
              { value: "startAt", label: "Más antiguas primero" },
              { value: "-startAt", label: "Más recientes primero" },
            ]}
          />
        </div>
        <div className="flex flex-wrap gap-2 sm:mt-[26px]">
          <button type="submit" className="crm-button primary">
            <FunnelIcon size={20} aria-hidden />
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
          Solo los turnos de un cliente.
          <Link
            href={bookingsHref(base, { ...filters, customerId: undefined })}
            className={linkClass}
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
  listQuery,
  timeZone,
}: {
  items: BookingSummary[];
  base: string;
  listQuery: string;
  timeZone: string;
}) {
  return (
    // Tinted by status over a surface, as in the agenda.
    <ul className="space-y-2 md:hidden">
      {items.map((booking) => (
        <li key={booking.id} className="rounded-xl bg-surface">
          <Link
            href={`${base}/${booking.id}${listQuery}`}
            className={`press block space-y-1.5 rounded-xl border p-4 hover:border-accent ${bookingTones[booking.status].card}`}
          >
            <span className="flex flex-wrap items-start justify-between gap-2">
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
  listQuery,
  timeZone,
}: {
  items: BookingSummary[];
  base: string;
  listQuery: string;
  timeZone: string;
}) {
  const head =
    "px-4 py-3 text-left text-xs font-medium tracking-wide text-muted uppercase";
  const cell = "px-4 py-3 align-middle wrap-anywhere";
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
                  href={`${base}/${booking.id}${listQuery}`}
                  className="inline-grid min-h-11 grid-cols-[1fr_auto] items-center gap-x-2 rounded-lg font-mono font-medium hover:text-accent"
                >
                  <CaretRightIcon
                    className="col-start-2 row-span-2 row-start-1 text-accent"
                    size={16}
                    aria-hidden
                  />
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
