import { notFound } from "next/navigation";
import { SectionHeader } from "@/components/section-header";
import {
  bookingsMockEnabled,
  getBookingPermissions,
  listBookableServices,
  listFreeSlots,
  listServiceResources,
} from "@/lib/api/bookings";
import { BookingFailureNotice } from "../booking-failure";
import { BookingCreateForm, type ServiceOption } from "./booking-create-form";

type Props = PageProps<"/crm/[tenantId]/bookings/new">;

// The only day with free slots in the RES-02 fixture the mock serves.
// TODO(RES-03 #92): start on the business's today once the real API answers.
const FIXTURE_DAY = "2026-12-14";

export default async function NewBookingPage({ params }: Props) {
  if (!bookingsMockEnabled()) notFound();
  const { tenantId } = await params;
  const base = `/crm/${tenantId}/bookings`;
  const header = (
    <SectionHeader
      title="Nuevo turno"
      description="Para un cliente que ya está registrado. Queda confirmado al guardarlo."
    />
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
  // TODO(OPE-02 PR 4a-3): show the no-permission notice here instead.
  if (!permissions.value.canCreate) notFound();

  const services = await listBookableServices(tenantId);
  if (!services.ok) return failure(services.failure);
  const options: ServiceOption[] = [];
  for (const service of services.value) {
    const resources = await listServiceResources(tenantId, service.id);
    if (!resources.ok) return failure(resources.failure);
    options.push({
      id: service.id,
      name: service.name,
      resources: resources.value
        .filter(({ isActive }) => isActive)
        .map(({ id, name }) => ({ id, name })),
    });
  }

  // The first service opens with its slots already loaded.
  const slots = options[0]
    ? await listFreeSlots(tenantId, {
        serviceId: options[0].id,
        from: FIXTURE_DAY,
        to: FIXTURE_DAY,
      })
    : null;

  return (
    <>
      {header}
      <BookingCreateForm
        tenantId={tenantId}
        services={options}
        initialDate={FIXTURE_DAY}
        initialSlots={!slots ? [] : slots.ok ? slots.value : null}
        cancelHref={base}
      />
    </>
  );
}
