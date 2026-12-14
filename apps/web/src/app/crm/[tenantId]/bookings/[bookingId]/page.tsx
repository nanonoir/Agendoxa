import type { BookingDetail, BookingEvent } from "@agendoxa/shared";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Fragment } from "react";
import { SectionHeader } from "@/components/section-header";
import { StatusChip } from "@/components/status-chip";
import {
  bookingsEnabled,
  bookingsMockEnabled,
  getBooking,
  getBookingEvents,
  getBookingPermissions,
  getBookingTimezone,
  type BookingFailure,
} from "@/lib/api/bookings";
import { customersEnabled } from "@/lib/api/customers";
import { getCurrentSession } from "@/lib/api/session";
import { clock, localDate, longDate, readNow } from "../../agenda/agenda-time";
import {
  bookingOriginLabel,
  depositStateLabel,
  formatCustomerName,
  formatPrice,
} from "../../customers/customer-copy";
import { bookingDay, bookingTimes } from "../booking-copy";
import { BookingFailureNotice } from "../booking-failure";
import {
  actorLabel,
  eventLabel,
  eventReasonLabel,
  lateChangeLabel,
  noticeLabel,
  readHistory,
} from "../booking-history.mjs";
import { bookingActions } from "../booking-lifecycle.mjs";
import { runBookingLifecycle } from "./booking-lifecycle-actions";
import { BookingLifecycle } from "./booking-lifecycle-forms";

type Props = PageProps<"/crm/[tenantId]/bookings/[bookingId]">;
type History =
  | { kind: "ok"; events: BookingEvent[] }
  | { kind: "contract" }
  | { kind: "failure"; failure: BookingFailure };

const panelClass =
  "space-y-4 rounded-xl border border-border bg-surface p-4 sm:p-6";
const actionClass =
  "press inline-flex min-h-11 items-center rounded-md border border-border bg-background px-3 text-sm font-medium text-foreground hover:border-accent";

// A failed or broken history read stays inside its section: the booking
// itself is still worth showing.
async function loadHistory(
  tenantId: string,
  bookingId: string,
): Promise<History> {
  try {
    const result = await getBookingEvents(tenantId, bookingId);
    return result.ok
      ? readHistory(result.value)
      : { kind: "failure", failure: result.failure };
  } catch {
    // The adapter throws when a success breaks the contract, such as an
    // empty list (bookingEventListSchema requires the CREATED event).
    return { kind: "contract" };
  }
}

export default async function BookingDetailPage({ params }: Props) {
  if (!bookingsEnabled()) notFound();
  const { tenantId, bookingId } = await params;
  const listHref = `/crm/${tenantId}/bookings`;
  const selfHref = `${listHref}/${bookingId}`;
  const [detail, history, zone, permissions, session] = await Promise.all([
    getBooking(tenantId, bookingId),
    loadHistory(tenantId, bookingId),
    getBookingTimezone(tenantId),
    getBookingPermissions(tenantId),
    bookingsMockEnabled() ? null : getCurrentSession(),
  ]);
  const back = (
    <Link
      href={listHref}
      className="inline-flex min-h-11 items-center self-start text-sm font-medium text-muted underline-offset-4 hover:text-foreground hover:underline"
    >
      ← Reservas
    </Link>
  );

  const unavailable = (failure: BookingFailure) => {
    const gone = failure.kind === "not_found";
    return (
      <>
        {back}
        <SectionHeader title={gone ? "Reserva no disponible" : "Reserva"} />
        <BookingFailureNotice
          failure={failure}
          subject="esta reserva"
          notFound="No existe o no pertenece a este negocio."
          retryHref={selfHref}
        />
      </>
    );
  };
  if (!detail.ok) return unavailable(detail.failure);
  if (!zone.ok) return unavailable(zone.failure);

  const { booking } = detail.value;
  const tz = zone.value;
  // Without the grants, or without the session that signs a command, the
  // detail stays read-only; the API would refuse the command anyway.
  const userId =
    session?.kind === "authenticated" ? session.session.user.id : null;
  const signed = session === null || userId !== null;
  const actions = bookingActions(
    booking,
    detail.value.noticeMinutes,
    permissions.ok && signed
      ? permissions.value
      : { canCancel: false, canRecordOutcome: false, canCorrectOutcome: false },
    readNow(),
  );
  const command = runBookingLifecycle.bind(null, tenantId, booking.id, userId);
  const day = longDate(localDate(Date.parse(booking.startAt), tz));
  return (
    <>
      {back}
      {/* A long name without spaces (up to 120) breaks instead of overflowing. */}
      <div className="min-w-0 [overflow-wrap:anywhere]">
        <SectionHeader
          title={formatCustomerName(booking.customer.fullName)}
          description={`${day}, ${bookingTimes(booking, tz)} · ${booking.service.name}`}
        />
      </div>
      <div className="animate-enter space-y-4">
        <BookingData
          detail={detail.value}
          tz={tz}
          customerHref={
            customersEnabled()
              ? `/crm/${tenantId}/customers/${booking.customer.id}`
              : null
          }
        />
        <BookingLifecycle
          actions={actions}
          noticeMinutes={detail.value.noticeMinutes}
          slot={{ startAt: booking.startAt, resourceId: booking.resource.id }}
          cancelAction={command.bind(null, "cancel")}
          recordAction={command.bind(null, "record")}
          correctAction={command.bind(null, "correct")}
        />
        <section aria-labelledby="booking-history" className={panelClass}>
          <h2 id="booking-history" className="text-lg font-semibold">
            Historial
          </h2>
          {history.kind === "ok" ? (
            <HistoryList events={history.events} tz={tz} />
          ) : history.kind === "contract" ? (
            <p role="alert">
              El historial llegó incompleto y no se puede mostrar. Avisá al
              equipo técnico.
            </p>
          ) : history.failure.kind === "unavailable" ? (
            <div role="alert" className="space-y-3">
              <p>No pudimos cargar el historial.</p>
              <a href={selfHref} className={actionClass}>
                Reintentar
              </a>
            </div>
          ) : (
            <p role="alert">
              {history.failure.kind === "forbidden"
                ? "Tu rol no tiene permiso para ver el historial."
                : "No pudimos mostrar el historial de esta reserva."}
            </p>
          )}
        </section>
      </div>
    </>
  );
}

function BookingData({
  detail,
  customerHref,
  tz,
}: {
  detail: BookingDetail;
  customerHref: string | null;
  tz: string;
}) {
  const { booking } = detail;
  const customer = formatCustomerName(booking.customer.fullName);
  const rows: [string, React.ReactNode][] = [
    [
      "Estado",
      <span key="status" className="flex flex-wrap items-center gap-2">
        <StatusChip status={booking.status} />
        {booking.pendingOperationalClose
          ? "Falta registrar el resultado"
          : null}
        {booking.status === "HOLD" && booking.holdExpiresAt
          ? `Retenido hasta el ${bookingDay(booking.holdExpiresAt, tz)}, ${clock(booking.holdExpiresAt, tz)}`
          : null}
      </span>,
    ],
    [
      "Cliente",
      customerHref ? (
        <Link
          key="customer"
          href={customerHref}
          className="inline-flex min-h-11 max-w-full min-w-11 items-center font-medium underline underline-offset-4 [overflow-wrap:anywhere]"
        >
          {customer}
        </Link>
      ) : (
        customer
      ),
    ],
    ["Asiste", booking.attendeeName ?? customer],
    [
      "Teléfono de quien asiste",
      detail.attendeePhone ? (
        <span key="phone" className="font-mono">
          {detail.attendeePhone}
        </span>
      ) : (
        "Sin teléfono"
      ),
    ],
    ["Servicio", booking.service.name],
    ["Profesional", booking.resource.name],
    ["Precio acordado", formatPrice(booking.agreedPrice)],
    [
      "Seña",
      booking.requiredDeposit
        ? `${formatPrice(booking.requiredDeposit)} · ${depositStateLabel(booking.depositState)}`
        : "Sin seña",
    ],
    ["Origen", bookingOriginLabel(booking.origin)],
    ["Aviso mínimo", noticeLabel(detail.noticeMinutes)],
  ];
  if (detail.cancelReason)
    rows.push(["Motivo de cancelación", detail.cancelReason]);
  if (detail.blockedException)
    rows.push(["Excepción", "Creada con el cliente bloqueado"]);
  if (detail.depositException)
    rows.push(["Excepción", "Confirmada sin la seña requerida"]);

  return (
    <section aria-labelledby="booking-data" className={panelClass}>
      <h2 id="booking-data" className="text-lg font-semibold">
        Datos de la reserva
      </h2>
      <dl className="grid gap-x-6 gap-y-3 sm:grid-cols-[auto_1fr]">
        {rows.map(([term, value], index) => (
          <Fragment key={index}>
            <dt className="text-sm text-muted">{term}</dt>
            <dd className="min-w-0 [overflow-wrap:anywhere] max-sm:mb-1">
              {value}
            </dd>
          </Fragment>
        ))}
      </dl>
    </section>
  );
}

function HistoryList({ events, tz }: { events: BookingEvent[]; tz: string }) {
  return (
    <ol className="space-y-3 border-l-2 border-border pl-4">
      {events.map((event) => {
        const late = lateChangeLabel(event.lateChangeKind);
        return (
          <li key={event.id} className="space-y-1">
            <p className="flex flex-wrap items-baseline gap-x-2">
              <span className="font-semibold">
                {eventLabel(event.eventType)}
              </span>
              <span className="font-mono text-xs text-muted">
                {bookingDay(event.occurredAt, tz)} ·{" "}
                {clock(event.occurredAt, tz)}
              </span>
            </p>
            {event.toStatus && event.fromStatus !== event.toStatus ? (
              <p className="flex flex-wrap items-center gap-1.5 text-sm">
                {event.fromStatus ? (
                  <>
                    De <StatusChip status={event.fromStatus} /> a
                  </>
                ) : (
                  "Estado inicial:"
                )}{" "}
                <StatusChip status={event.toStatus} />
              </p>
            ) : null}
            <p className="text-sm text-muted">
              Por: {actorLabel(event.actorKind)}
              {late ? ` · ${late}` : null}
            </p>
            {event.reason ? (
              <p className="text-sm wrap-break-word">
                Motivo: {eventReasonLabel(event.reason)}
              </p>
            ) : null}
          </li>
        );
      })}
    </ol>
  );
}
