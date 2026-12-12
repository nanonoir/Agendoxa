import Link from "next/link";
import { notFound } from "next/navigation";
import { SectionHeader } from "@/components/section-header";
import {
  bookingsEnabled,
  bookingsMockEnabled,
  getBookingPermissions,
  getBookingTimezone,
  listBookableServices,
  listFreeSlots,
  listServiceResources,
} from "@/lib/api/bookings";
import { getCurrentSession } from "@/lib/api/session";
import { localDate, readNow } from "../../agenda/agenda-time";
import { BookingFailureNotice } from "../booking-failure";
import { createBookingAction } from "./booking-actions";
import { BookingCreateForm, type ServiceOption } from "./booking-create-form";

type Props = PageProps<"/crm/[tenantId]/bookings/new">;

const linkClass =
  "press inline-flex min-h-11 items-center rounded-[10px] border border-input bg-surface px-4 text-sm font-medium text-foreground hover:border-accent";
// The only day with free slots in the RES-02 fixture the mock serves.
const FIXTURE_DAY = "2026-12-14";

export default async function NewBookingPage({ params }: Props) {
  if (!bookingsEnabled()) notFound();
  const { tenantId } = await params;
  const mock = bookingsMockEnabled();
  const base = `/crm/${tenantId}/bookings`;
  // Back to the list beside the title, in the form's centered column.
  const header = (
    <div className="mx-auto flex w-full max-w-2xl items-start gap-3">
      <Link
        href={base}
        className="press grid size-11 shrink-0 place-items-center rounded-[10px] border border-input bg-surface text-foreground hover:border-accent"
      >
        <svg
          aria-hidden="true"
          viewBox="0 0 24 24"
          width="20"
          height="20"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <path d="M15 6l-6 6 6 6" />
        </svg>
        <span className="sr-only">Volver</span>
      </Link>
      <SectionHeader
        title="Nuevo turno"
        description="Para un cliente registrado o uno nuevo. Queda confirmado al guardarlo."
      />
    </div>
  );
  const failure = (
    result: Parameters<typeof BookingFailureNotice>[0]["failure"],
  ) => (
    <>
      {header}
      <BookingFailureNotice
        failure={result}
        subject="el formulario de turnos"
        notFound="No encontramos este negocio."
        retryHref={`${base}/new`}
      />
    </>
  );

  const permissions = await getBookingPermissions(tenantId);
  if (!permissions.ok) return failure(permissions.failure);
  if (!permissions.value.canCreate)
    return (
      <>
        {header}
        <div
          role="alert"
          className="mx-auto w-full max-w-2xl space-y-3 rounded-xl border border-border bg-surface p-4 sm:p-6"
        >
          <p>Tu rol no tiene permiso para dar turnos.</p>
          <Link href={base} className={linkClass}>
            Volver a Reservas
          </Link>
        </div>
      </>
    );

  const [services, zone, session] = await Promise.all([
    listBookableServices(tenantId),
    getBookingTimezone(tenantId),
    mock ? null : getCurrentSession(),
  ]);
  if (!services.ok) return failure(services.failure);
  if (!zone.ok) return failure(zone.failure);
  if (session?.kind === "unauthenticated")
    return failure({ kind: "unauthenticated" });
  if (session?.kind === "unavailable")
    return failure({ kind: "unavailable", retryWithSameKey: true });
  const userId = session?.session.user.id ?? null;
  const date = mock ? FIXTURE_DAY : localDate(readNow(), zone.value);
  const options: ServiceOption[] = [];
  for (const service of services.value) {
    const resources = await listServiceResources(tenantId, service.id);
    if (!resources.ok) return failure(resources.failure);
    options.push({
      id: service.id,
      name: service.name,
      durationMinutes: service.durationMinutes,
      price: service.price,
      resources: resources.value
        .filter(({ isActive }) => isActive)
        .map(({ id, name }) => ({ id, name })),
    });
  }

  // The first service opens with its slots already loaded.
  const slots = options[0]
    ? await listFreeSlots(tenantId, {
        serviceId: options[0].id,
        from: date,
        to: date,
      })
    : null;

  return (
    <>
      {header}
      <BookingCreateForm
        tenantId={tenantId}
        services={options}
        initialDate={date}
        initialSlots={!slots ? [] : slots.ok ? slots.value : null}
        cancelHref={base}
        timeZone={zone.value}
        createAction={createBookingAction.bind(null, tenantId, userId)}
      />
    </>
  );
}
