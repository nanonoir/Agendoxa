import type { BookingSummary } from "@agendoxa/shared";
import Link from "next/link";
import { Suspense } from "react";
import { SectionHeader } from "@/components/section-header";
import { Skeleton } from "@/components/skeleton";
import { StatusChip } from "@/components/status-chip";
import { agendaEnabled, getAgenda } from "@/lib/api/agenda";
import {
  bookingsEnabled,
  getBookingPermissions,
  getBookingTimezone,
  type BookingFailure,
} from "@/lib/api/bookings";
import { bookingFailure } from "@/lib/api/bookings-contract.mjs";
import { customersEnabled } from "@/lib/api/customers";
import { ApiHttpError } from "@/lib/api/http-client";
import { clock, longDate, readNow } from "./agenda/agenda-time";
import { bookingNameTone, bookingTones } from "./booking-tone";
import { BookingFailureNotice } from "./bookings/booking-failure";
import { formatCustomerName } from "./customers/customer-copy";
import {
  bookingsInRange,
  summarizeDay,
  todayRange,
  upcomingBookings,
} from "./operation-home.mjs";

const panelClass = "rounded-xl border border-border bg-surface p-4 sm:p-6";
const linkClass =
  "press inline-flex min-h-11 items-center rounded-[10px] border border-input bg-background px-4 text-sm font-medium text-foreground hover:border-accent";
const subject = "los turnos de hoy";
const missing = "La operación de este negocio todavía no está disponible.";

// Entry of the Operation section (FEF-01 §7.1): today's bookings in the
// business timezone and shortcuts. Every block needs schedule.view, which
// getBookingPermissions checks, and nothing is read without it. Hiding a
// block or link is usability only: the API checks again (API-DM-08).
// Internal notices stay out until a real source exists (NOT-01).
export default async function OperationPage({
  params,
}: PageProps<"/crm/[tenantId]">) {
  const { tenantId } = await params;
  const base = `/crm/${tenantId}`;
  const access = await getBookingPermissions(tenantId);
  if (!access.ok) {
    return (
      <>
        <SectionHeader title="Operación" />
        {access.failure.kind === "forbidden" ? (
          <div className={`${panelClass} space-y-2`}>
            <p>
              Tu rol no tiene permiso para ver turnos, reservas ni clientes de
              este negocio.
            </p>
            <p className="text-muted">
              Las secciones que podés usar están en el menú. Si necesitás ver la
              operación, pedile acceso a quien administra el negocio.
            </p>
          </div>
        ) : (
          <BookingFailureNotice
            failure={access.failure}
            subject={subject}
            notFound={missing}
            retryHref={base}
          />
        )}
      </>
    );
  }

  const { canCreate } = access.value;
  const zone = await getBookingTimezone(tenantId);
  const now = readNow();
  const today = zone.ok ? todayRange(now, zone.value) : null;
  return (
    <>
      <SectionHeader
        title="Operación"
        description={today ? longDate(today.date) : undefined}
      />
      {!zone.ok ? (
        <BookingFailureNotice
          failure={zone.failure}
          subject={subject}
          notFound={missing}
          retryHref={base}
        />
      ) : today && agendaEnabled() ? (
        <Suspense fallback={<TodayLoading />}>
          <Today
            tenantId={tenantId}
            base={base}
            timeZone={zone.value}
            today={today}
            now={now}
            canCreate={canCreate}
          />
        </Suspense>
      ) : null}
      <QuickLinks base={base} canCreate={canCreate} />
    </>
  );
}

async function Today({
  tenantId,
  base,
  timeZone,
  today,
  now,
  canCreate,
}: {
  tenantId: string;
  base: string;
  timeZone: string;
  today: ReturnType<typeof todayRange>;
  now: number;
  canCreate: boolean;
}) {
  let bookings: BookingSummary[];
  try {
    const agenda = await getAgenda(tenantId, {
      from: today.date,
      to: today.date,
    });
    bookings = bookingsInRange(agenda.bookings, today);
  } catch (cause) {
    // A failed read stays inside this block; the shortcuts still render.
    const failure: BookingFailure =
      cause instanceof ApiHttpError
        ? bookingFailure(cause.status, cause.body)
        : { kind: "unavailable", retryWithSameKey: true };
    return (
      <BookingFailureNotice
        failure={failure}
        subject={subject}
        notFound={missing}
        retryHref={base}
      />
    );
  }

  if (bookings.length === 0)
    return (
      <section
        aria-labelledby="today-title"
        className={`${panelClass} space-y-3`}
      >
        <h2 id="today-title" className="font-semibold">
          No hay turnos para hoy
        </h2>
        {canCreate ? (
          <Link href={`${base}/bookings/new`} className={linkClass}>
            Dar un nuevo turno
          </Link>
        ) : null}
      </section>
    );

  const { total, byStatus, pendingClose } = summarizeDay(bookings);
  const next = upcomingBookings(bookings, now);
  return (
    <div className="animate-enter flex flex-col gap-6">
      <section
        aria-labelledby="summary-title"
        className={`${panelClass} space-y-4`}
      >
        <h2 id="summary-title" className="text-sm font-medium text-muted">
          Resumen del día
        </h2>
        <p className="text-3xl font-semibold tracking-tight">
          {total} {total === 1 ? "turno" : "turnos"} hoy
        </p>
        <ul
          aria-label="Turnos de hoy por estado"
          className="flex flex-wrap gap-2"
        >
          {byStatus.map(({ status, count }) => (
            <li
              key={status}
              className="inline-flex items-center gap-2 rounded-full border border-border bg-background py-1 pr-3 pl-1"
            >
              <StatusChip status={status} />
              <span className="font-mono text-sm font-medium">{count}</span>
            </li>
          ))}
        </ul>
        {pendingClose > 0 ? (
          <p className="flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-border pt-4 text-sm">
            <span>
              <span aria-hidden="true" className="mr-1.5 text-status-hold">
                ⚠
              </span>
              {pendingClose === 1
                ? "1 turno terminó sin resultado registrado."
                : `${pendingClose} turnos terminaron sin resultado registrado.`}
            </span>
            <Link
              href={`${base}/agenda`}
              className="font-medium underline underline-offset-4"
            >
              Revisar en la agenda
            </Link>
          </p>
        ) : null}
      </section>

      <section aria-labelledby="upcoming-title" className="space-y-3">
        <h2 id="upcoming-title" className="text-lg font-semibold">
          Próximos turnos
        </h2>
        {next.length === 0 ? (
          <p className={`${panelClass} text-muted`}>
            No quedan turnos por delante hoy.
          </p>
        ) : (
          <ol className="space-y-2">
            {next.map((booking) => (
              <li key={booking.id} className="rounded-xl bg-surface">
                <UpcomingCard
                  booking={booking}
                  base={base}
                  timeZone={timeZone}
                />
              </li>
            ))}
          </ol>
        )}
      </section>
    </div>
  );
}

function UpcomingCard({
  booking,
  base,
  timeZone,
}: {
  booking: BookingSummary;
  base: string;
  timeZone: string;
}) {
  const tone = bookingTones[booking.status];
  return (
    <Link
      href={`${base}/bookings/${booking.id}`}
      className={`press flex items-start gap-4 rounded-xl border p-4 hover:border-accent ${tone.card}`}
    >
      <span className={`w-12 shrink-0 font-mono font-medium ${tone.text}`}>
        {clock(booking.startAt, timeZone)}
      </span>
      <span className="min-w-0 flex-1 space-y-1">
        <span
          className={`block font-semibold wrap-break-word ${bookingNameTone(booking.status)}`}
        >
          {formatCustomerName(booking.customer.fullName)}
        </span>
        <span className="block text-sm text-muted wrap-break-word">
          {booking.service.name} · {booking.resource.name}
        </span>
        {booking.pendingOperationalClose ? (
          <span className="block text-sm font-medium">
            <span aria-hidden="true">⚠ </span>Falta registrar el resultado
          </span>
        ) : null}
      </span>
      <StatusChip status={booking.status} />
    </Link>
  );
}

function TodayLoading() {
  return (
    <div role="status" className="flex flex-col gap-6">
      <span className="sr-only">Cargando los turnos de hoy…</span>
      <div className={`${panelClass} space-y-4`}>
        <Skeleton className="h-4 w-32" />
        <Skeleton className="h-8 w-40" />
        <Skeleton className="h-7 w-full max-w-sm rounded-full" />
      </div>
      {[0, 1, 2].map((row) => (
        <div key={row} className={`${panelClass} flex gap-4`}>
          <Skeleton className="h-5 w-12" />
          <Skeleton className="h-5 w-48" />
        </div>
      ))}
    </div>
  );
}

const shortcuts = [
  { path: "/agenda", label: "Agenda", hint: "El día por profesional" },
  { path: "/bookings", label: "Reservas", hint: "Buscar y filtrar" },
  { path: "/customers", label: "Clientes", hint: "Fichas e historial" },
] as const;

// Each section needs schedule.view, already checked; Nuevo turno also needs
// bookings.create. A disabled module (legacy demo) hides its link.
function QuickLinks({ base, canCreate }: { base: string; canCreate: boolean }) {
  const enabled: Record<string, boolean> = {
    "/agenda": agendaEnabled(),
    "/bookings": bookingsEnabled(),
    "/customers": customersEnabled(),
  };
  const links = [
    ...shortcuts.filter(({ path }) => enabled[path]),
    ...(canCreate
      ? [
          {
            path: "/bookings/new",
            label: "Nuevo turno",
            hint: "Cargar una reserva",
          },
        ]
      : []),
  ];
  if (links.length === 0) return null;
  return (
    <nav aria-labelledby="shortcuts-title" className="space-y-3">
      <h2 id="shortcuts-title" className="text-lg font-semibold">
        Accesos rápidos
      </h2>
      <ul className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        {links.map(({ path, label, hint }) => (
          <li key={path}>
            <Link
              href={`${base}${path}`}
              className="press flex h-full min-h-11 flex-col gap-0.5 rounded-xl border border-border bg-surface p-4 hover:border-accent"
            >
              <span className="font-semibold">{label}</span>
              <span className="text-xs text-muted">{hint}</span>
            </Link>
          </li>
        ))}
      </ul>
    </nav>
  );
}
