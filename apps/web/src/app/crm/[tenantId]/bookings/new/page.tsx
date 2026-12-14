import Link from "next/link";
import { CaretLeftIcon } from "@phosphor-icons/react/dist/ssr/CaretLeft";
import { bookingsHref, readBookingFilters } from "../booking-filters.mjs";
import { notFound } from "next/navigation";
import { CrmAlert } from "@/components/crm-alert";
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

const linkClass = "crm-button";
// The only day with free slots in the RES-02 fixture the mock serves.
const FIXTURE_DAY = "2026-12-14";

export default async function NewBookingPage({ params, searchParams }: Props) {
  if (!bookingsEnabled()) notFound();
  const { tenantId } = await params;
  const mock = bookingsMockEnabled();
  const base = `/crm/${tenantId}/bookings`;
  const filters = readBookingFilters(await searchParams);
  const listQuery = bookingsHref("", filters, filters.cursor);
  // Back to the list beside the title, in the form's centered column.
  const header = (
    <div className="mx-auto flex w-full max-w-6xl items-start gap-3">
      <Link href={base + listQuery} className={linkClass}>
        <CaretLeftIcon size={20} aria-hidden />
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
        retryHref={`${base}/new${listQuery}`}
      />
    </>
  );

  const permissions = await getBookingPermissions(tenantId);
  if (!permissions.ok) return failure(permissions.failure);
  if (!permissions.value.canCreate)
    return (
      <>
        {header}
        <div className="mx-auto w-full max-w-2xl">
          <CrmAlert
            variant="error"
            title="Sin permiso para dar turnos"
            actions={
              <Link href={base + listQuery} className={linkClass}>
                Volver a Turnos
              </Link>
            }
          >
            Tu rol no tiene permiso para dar turnos.
          </CrmAlert>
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
        base={base}
        listQuery={listQuery}
        timeZone={zone.value}
        createAction={createBookingAction.bind(null, tenantId, userId)}
      />
    </>
  );
}
