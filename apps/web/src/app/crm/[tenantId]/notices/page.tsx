import Link from "next/link";
import { notFound } from "next/navigation";
import { SectionHeader } from "@/components/section-header";
import { bookingsEnabled, getBookingTimezone } from "@/lib/api/bookings";
import { listInternalNotices } from "@/lib/api/internal-notices";
import { BookingFailureNotice } from "../bookings/booking-failure";

type Props = PageProps<"/crm/[tenantId]/notices">;

const description =
  "Avisos internos de turnos que un cliente creó, canceló o movió por WhatsApp. Horarios en la zona del negocio.";
const OPERATION_LABEL = {
  CREATE: "Turno confirmado por WhatsApp",
  CANCEL: "Turno cancelado por WhatsApp",
  RESCHEDULE: "Turno movido por WhatsApp",
} as const;
const linkClass =
  "press inline-flex min-h-11 items-center justify-center rounded-[10px] border border-input bg-surface px-4 text-sm font-medium text-foreground hover:border-accent";

function formatMoment(instant: string, timeZone: string): string {
  return new Intl.DateTimeFormat("es-AR", {
    dateStyle: "medium",
    timeStyle: "short",
    timeZone,
  }).format(new Date(instant));
}

export default async function NoticesPage({ params, searchParams }: Props) {
  if (!bookingsEnabled()) notFound();
  const { tenantId } = await params;
  const { cursor } = await searchParams;
  const base = `/crm/${tenantId}/notices`;
  const after = typeof cursor === "string" ? cursor : undefined;
  const retryHref = after
    ? `${base}?cursor=${encodeURIComponent(after)}`
    : base;
  const [zone, result] = await Promise.all([
    getBookingTimezone(tenantId),
    listInternalNotices(tenantId, after),
  ]);
  const failure = !zone.ok ? zone.failure : !result.ok ? result.failure : null;

  let body: React.ReactNode;
  if (failure) {
    body = (
      <BookingFailureNotice
        failure={failure}
        subject="los avisos de este negocio"
        notFound="No encontramos los avisos de este negocio."
        retryHref={retryHref}
      />
    );
  } else if (!zone.ok || !result.ok) {
    return null;
  } else if (result.value.items.length === 0) {
    body = (
      <p className="rounded-xl border border-border bg-surface p-4 text-muted sm:p-6">
        {after
          ? "No hay más avisos."
          : "Todavía no hay avisos de turnos hechos por WhatsApp."}
      </p>
    );
  } else {
    const { items, nextCursor } = result.value;
    body = (
      <section aria-labelledby="notices-list" className="space-y-3">
        <h2 id="notices-list" className="sr-only">
          Avisos
        </h2>
        <ul className="space-y-2">
          {items.map((notice) => (
            <li
              key={notice.id}
              className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-surface p-4"
            >
              <div className="space-y-1">
                <p className="font-semibold">
                  {OPERATION_LABEL[notice.operation]}
                </p>
                <p className="text-sm text-muted">
                  <time dateTime={notice.confirmedAt}>
                    {formatMoment(notice.confirmedAt, zone.value)}
                  </time>
                </p>
              </div>
              <Link
                href={`/crm/${tenantId}/bookings/${notice.bookingId}`}
                className={linkClass}
              >
                Ver el turno
              </Link>
            </li>
          ))}
        </ul>
        {after || nextCursor ? (
          <nav
            aria-label="Páginas de avisos"
            className="flex flex-wrap justify-between gap-2"
          >
            {after ? (
              <Link href={base} className={linkClass}>
                Volver al inicio
              </Link>
            ) : (
              <span />
            )}
            {nextCursor ? (
              <Link
                href={`${base}?cursor=${encodeURIComponent(nextCursor)}`}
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
    <div className="flex flex-col gap-6">
      <SectionHeader title="Avisos" description={description} />
      <div className="animate-enter">{body}</div>
    </div>
  );
}
