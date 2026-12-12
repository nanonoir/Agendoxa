import type {
  BookingPage,
  CustomerDetail,
  RestrictionList,
} from "@agendoxa/shared";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { SectionHeader } from "@/components/section-header";
import { StatusChip } from "@/components/status-chip";
import {
  customersEnabled,
  customersMockEnabled,
  getCustomer,
  getCustomerPermissions,
  listCustomerBookings,
  listCustomerRestrictions,
  type CustomerPermissions,
} from "@/lib/api/customers";
import { ApiHttpError } from "@/lib/api/http-client";
import { runCustomerAction } from "../customer-actions";
import {
  bookingOriginLabel,
  contactPreferenceLabel,
  deletionStatusLabel,
  depositStateLabel,
  formatCustomerName,
  formatDateTime,
  formatPrice,
  restrictionChipClass,
  restrictionLabel,
} from "../customer-copy";
import {
  ApplyRestrictionForm,
  RemoveRestrictionForm,
  UpdateCustomerForm,
} from "../customer-forms";
import CustomerDetailLoading from "./loading";

type Props = PageProps<"/crm/[tenantId]/customers/[customerId]">;

const panelClass =
  "space-y-4 rounded-xl border border-border bg-surface p-4 sm:p-6";
const cardClass = "space-y-2 rounded-lg border border-border bg-background p-4";
const buttonLinkClass =
  "press inline-flex min-h-11 items-center justify-center rounded-md border border-border bg-background px-3 text-sm font-medium text-foreground hover:border-accent";

const first = (value: string | string[] | undefined) =>
  Array.isArray(value) ? value[0] : value;

export default async function CustomerDetailPage({
  params,
  searchParams,
}: Props) {
  if (!customersEnabled()) notFound();
  const { customerId } = await params;
  const query = await searchParams;
  const suspenseKey = `${customerId}:${first(query.bookingCursor) ?? ""}`;

  return (
    <Suspense key={suspenseKey} fallback={<CustomerDetailLoading />}>
      <CustomerDetailContent params={params} searchParams={searchParams} />
    </Suspense>
  );
}

async function CustomerDetailContent({ params, searchParams }: Props) {
  const { tenantId, customerId } = await params;
  const rawParams = await searchParams;
  const bookingCursor = first(rawParams.bookingCursor)?.trim() || undefined;
  const listPath = `/crm/${tenantId}/customers`;
  const detailPath = `${listPath}/${customerId}`;

  let permissions: CustomerPermissions;
  let customer: CustomerDetail;
  let restrictions: RestrictionList;
  try {
    [permissions, customer, restrictions] = await Promise.all([
      getCustomerPermissions(tenantId),
      getCustomer(tenantId, customerId),
      listCustomerRestrictions(tenantId, customerId),
    ]);
  } catch (error) {
    const status = error instanceof ApiHttpError ? error.status : undefined;
    return (
      <>
        <SectionHeader title="Ficha de cliente" />
        <div role="alert" className={panelClass}>
          {status === 401 || status === 403 ? (
            <p>No tenés permiso para ver este cliente.</p>
          ) : status === 404 ? (
            <p>No encontramos este cliente en el negocio activo.</p>
          ) : (
            <form method="get" className="space-y-3">
              <p>No pudimos cargar la ficha del cliente.</p>
              <button type="submit" className={buttonLinkClass}>
                Reintentar
              </button>
            </form>
          )}
          <div>
            <Link href={listPath} className={buttonLinkClass}>
              Volver a clientes
            </Link>
          </div>
        </div>
      </>
    );
  }

  let bookingsPage: BookingPage | null = null;
  let bookingsError: "forbidden" | "unavailable" | null = null;
  try {
    bookingsPage = await listCustomerBookings(tenantId, customerId, {
      cursor: bookingCursor,
    });
  } catch (error) {
    const status = error instanceof ApiHttpError ? error.status : undefined;
    bookingsError =
      status === 401 || status === 403 ? "forbidden" : "unavailable";
  }

  const totalLateChanges =
    customer.indicators.lateCancellationCount +
    customer.indicators.lateRescheduleCount;

  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Link href={listPath} className={buttonLinkClass}>
          ← Volver a clientes
        </Link>
        {customer.currentRestriction ? (
          <span
            className={`inline-flex items-center rounded-sm px-2.5 py-1 text-xs font-semibold ${restrictionChipClass(customer.currentRestriction)}`}
          >
            {restrictionLabel(customer.currentRestriction)}
          </span>
        ) : null}
      </div>

      <SectionHeader
        title={formatCustomerName(customer.fullName)}
        description={
          customer.phone
            ? `Teléfono ${customer.phone} · Alta ${formatDateTime(customer.createdAt)}`
            : `Sin teléfono registrado · Alta ${formatDateTime(customer.createdAt)}`
        }
      />

      <div className="animate-enter space-y-5">
        {customer.currentRestriction === "BLOCKED" ? (
          <aside
            role="status"
            aria-label="Advertencia de cliente bloqueado"
            className="space-y-2 rounded-xl border-2 border-status-no-show bg-status-no-show/10 p-4 sm:p-5"
          >
            <div className="flex flex-wrap items-center gap-2">
              <span className="inline-flex items-center rounded-sm bg-status-no-show px-2 py-0.5 text-xs font-semibold text-background">
                BLOCKED · BR-CLI-09
              </span>
              <h2 className="text-base font-semibold text-foreground">
                Cliente bloqueado para reservas automáticas por WhatsApp
              </h2>
            </div>
            <p className="text-sm text-foreground">
              Este cliente tiene una restricción <strong>BLOCKED</strong> activa
              y no puede crear nuevas reservas por WhatsApp.
            </p>
            <p className="text-sm text-muted">
              {permissions.canCreateBooking
                ? "Tu rol tiene permiso para crear turnos: si decidís registrar una reserva excepcional desde el CRM (OPE-02), deberás confirmar esta advertencia. Se registrará tu usuario y la excepción sin levantar el bloqueo; siguen aplicando disponibilidad, políticas y pagos requeridos."
                : "Solo el personal con permiso para crear turnos puede registrar una reserva excepcional desde el CRM tras confirmar esta advertencia, dejando registro del actor y sin levantar el bloqueo."}
            </p>
          </aside>
        ) : null}

        {customer.currentRestriction === "FULL_PREPAYMENT" ? (
          <aside
            role="status"
            aria-label="Restricción de pago total requerido"
            className="space-y-1 rounded-xl border border-status-hold bg-status-hold/10 p-4 sm:p-5"
          >
            <div className="flex flex-wrap items-center gap-2">
              <span className="inline-flex items-center rounded-sm bg-status-hold px-2 py-0.5 text-xs font-semibold text-background">
                FULL_PREPAYMENT · BR-SEN-04
              </span>
              <h2 className="text-base font-semibold text-foreground">
                Pago total requerido (100%)
              </h2>
            </div>
            <p className="text-sm text-muted">
              Esta restricción reemplaza la regla habitual de seña: exige el
              100% verificado e imputado antes de confirmar, salvo excepción de
              administración (BR-CLI-09).
            </p>
          </aside>
        ) : null}

        {customer.deletionStatus !== "NONE" ? (
          <div
            role="status"
            className="rounded-xl border border-border bg-surface px-4 py-3 text-sm text-muted"
          >
            <strong className="text-foreground">
              {deletionStatusLabel(customer.deletionStatus)}
            </strong>
            {customer.deletionStatus === "REQUESTED" && customer.deletionDueAt
              ? ` · Fecha límite: ${formatDateTime(customer.deletionDueAt)}. El registro sigue visible hasta resolver reservas y saldos pendientes.`
              : " · El nombre y el teléfono fueron eliminados manteniendo la integridad histórica (BR-DAT-03)."}
          </div>
        ) : null}

        <section
          aria-labelledby="customer-profile-heading"
          className={panelClass}
        >
          <div className="space-y-1">
            <h2 id="customer-profile-heading" className="text-lg font-semibold">
              Datos del cliente
            </h2>
            <p className="text-sm text-muted">
              Los datos y preferencias son independientes por negocio
              (BR-CLI-02). Las preferencias de contacto se muestran solo en modo
              lectura.
            </p>
          </div>

          <dl className="grid gap-3 text-sm sm:grid-cols-3">
            <div className={cardClass}>
              <dt className="text-xs text-muted">Recordatorios</dt>
              <dd className="font-medium text-foreground">
                {contactPreferenceLabel(customer.reminderPreference)}
              </dd>
            </div>
            <div className={cardClass}>
              <dt className="text-xs text-muted">Lista de espera</dt>
              <dd className="font-medium text-foreground">
                {contactPreferenceLabel(customer.waitlistPreference)}
              </dd>
            </div>
            <div className={cardClass}>
              <dt className="text-xs text-muted">Estado de eliminación</dt>
              <dd className="font-medium text-foreground">
                {deletionStatusLabel(customer.deletionStatus)}
              </dd>
            </div>
          </dl>

          {permissions.canManage ? (
            <div className="border-t border-border pt-4">
              <UpdateCustomerForm
                initialFullName={customer.fullName}
                initialPhone={customer.phone}
                action={runCustomerAction.bind(
                  null,
                  tenantId,
                  "updateCustomer",
                  customer.id,
                )}
              />
            </div>
          ) : customersMockEnabled() ? (
            <p className="text-xs text-muted">
              Tu rol no tiene permiso{" "}
              <code className="font-mono">customers.manage</code> para editar
              datos de clientes.
            </p>
          ) : null}
        </section>

        <section
          aria-labelledby="customer-indicators-heading"
          className={panelClass}
        >
          <div className="space-y-1">
            <h2
              id="customer-indicators-heading"
              className="text-lg font-semibold"
            >
              Indicadores operativos
            </h2>
            <p className="text-sm text-muted">
              Indicadores informativos calculados sobre las reservas del
              solicitante en este negocio. No aplican sanciones automáticas
              (BR-CLI-07 y BR-CLI-12).
            </p>
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            <div className={cardClass}>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-xs font-medium text-muted">
                  Ausencias (NO_SHOW) · BR-CLI-07
                </p>
                {customer.indicators.problematic ? (
                  <span className="inline-flex items-center rounded-sm border border-status-no-show/50 bg-status-no-show/10 px-2 py-0.5 text-xs font-semibold text-foreground">
                    Indicador activo (2+ ausencias)
                  </span>
                ) : null}
              </div>
              <p className="font-mono text-2xl font-semibold text-foreground">
                {customer.indicators.noShowCount}
              </p>
              <p className="text-xs text-muted">
                {customer.indicators.problematic
                  ? "Superó el umbral de 2 ausencias. Es una señal informativa para el equipo y no restringe al cliente automáticamente."
                  : "Se marca como indicador interno a partir de 2 ausencias."}
              </p>
            </div>

            <div className={cardClass}>
              <p className="text-xs font-medium text-muted">
                Cambios tardíos (separados de ausencias) · BR-CLI-12
              </p>
              <p className="font-mono text-2xl font-semibold text-foreground">
                {totalLateChanges}
              </p>
              <dl className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted">
                <div>
                  <dt className="inline">Cancelaciones tardías: </dt>
                  <dd className="inline font-mono font-medium text-foreground">
                    {customer.indicators.lateCancellationCount}
                  </dd>
                </div>
                <div>
                  <dt className="inline">Reprogramaciones tardías: </dt>
                  <dd className="inline font-mono font-medium text-foreground">
                    {customer.indicators.lateRescheduleCount}
                  </dd>
                </div>
              </dl>
              <p className="text-xs text-muted">
                Nunca se suman como ausencias ni aplican sanciones automáticas.
              </p>
            </div>
          </div>
        </section>

        <section
          aria-labelledby="customer-restrictions-heading"
          className={panelClass}
        >
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <h2
              id="customer-restrictions-heading"
              className="text-lg font-semibold"
            >
              Restricciones e historial
            </h2>
            <p className="text-xs text-muted">
              Estado actual:{" "}
              <strong className="text-foreground">
                {customer.currentRestriction
                  ? restrictionLabel(customer.currentRestriction)
                  : "Sin restricción activa"}
              </strong>
            </p>
          </div>

          {permissions.canRestrict ? (
            <div className="grid gap-4 border-b border-border pb-4 sm:grid-cols-2">
              <div className={cardClass}>
                <h3 className="text-sm font-semibold text-foreground">
                  {customer.currentRestriction
                    ? "Reemplazar restricción activa"
                    : "Aplicar restricción"}
                </h3>
                <ApplyRestrictionForm
                  currentRestriction={customer.currentRestriction}
                  action={runCustomerAction.bind(
                    null,
                    tenantId,
                    "applyRestriction",
                    customer.id,
                  )}
                />
              </div>

              <div className={cardClass}>
                <h3 className="text-sm font-semibold text-foreground">
                  Quitar restricción activa
                </h3>
                {customer.currentRestriction ? (
                  <RemoveRestrictionForm
                    action={runCustomerAction.bind(
                      null,
                      tenantId,
                      "removeRestriction",
                      customer.id,
                    )}
                  />
                ) : (
                  <p className="text-sm text-muted">
                    Este cliente no tiene ninguna restricción activa para
                    quitar.
                  </p>
                )}
              </div>
            </div>
          ) : customersMockEnabled() ? (
            <p className="text-xs text-muted">
              Tu rol no tiene permiso{" "}
              <code className="font-mono">customers.restrict</code> para aplicar
              o quitar restricciones.
            </p>
          ) : null}

          <div className="space-y-3">
            <h3 className="text-sm font-semibold text-foreground">
              Historial de restricciones (más reciente primero)
            </h3>
            {restrictions.items.length === 0 ? (
              <p className="rounded-lg border border-border bg-background p-4 text-sm text-muted">
                Este cliente no tiene restricciones registradas en su historial.
              </p>
            ) : (
              <ol className="space-y-3">
                {restrictions.items.map((item) => {
                  const isActive = item.effectiveTo === null;
                  return (
                    <li key={item.id} className={cardClass}>
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-2">
                          <span
                            className={`inline-flex items-center rounded-sm px-2 py-0.5 text-xs font-medium ${restrictionChipClass(item.kind)}`}
                          >
                            {restrictionLabel(item.kind)}
                          </span>
                          <span className="rounded-sm border border-border bg-surface px-2 py-0.5 text-xs text-muted">
                            {isActive ? "Activa" : "Finalizada"}
                          </span>
                        </div>
                        <span className="font-mono text-xs text-muted">
                          Desde {formatDateTime(item.effectiveFrom)}
                        </span>
                      </div>

                      <p className="text-sm text-foreground">
                        <span className="text-muted">Motivo: </span>
                        {item.reason}
                      </p>
                      <p className="font-mono text-xs text-muted">
                        Aplicada por membresía {item.appliedByMembershipId}
                      </p>

                      {item.effectiveTo ? (
                        <div className="border-t border-border pt-2 text-xs text-muted">
                          <p>
                            Finalizada:{" "}
                            <span className="font-mono">
                              {formatDateTime(item.effectiveTo)}
                            </span>
                          </p>
                          {item.removalReason ? (
                            <p className="text-foreground">
                              <span className="text-muted">
                                Motivo de retiro:{" "}
                              </span>
                              {item.removalReason}
                            </p>
                          ) : null}
                          {item.removedByMembershipId ? (
                            <p className="font-mono">
                              Retirada por membresía{" "}
                              {item.removedByMembershipId}
                            </p>
                          ) : null}
                        </div>
                      ) : null}
                    </li>
                  );
                })}
              </ol>
            )}
          </div>
        </section>

        <section
          aria-labelledby="customer-bookings-heading"
          className={panelClass}
        >
          <div className="space-y-1">
            <h2
              id="customer-bookings-heading"
              className="text-lg font-semibold"
            >
              Historial de reservas
            </h2>
            <p className="text-sm text-muted">
              Reservas del cliente en este negocio ordenadas desde la más
              reciente.
            </p>
          </div>

          {bookingsError ? (
            <div role="alert" className={cardClass}>
              <p className="text-sm text-foreground">
                {bookingsError === "forbidden"
                  ? "No tenés permiso para ver el historial de reservas."
                  : "No pudimos cargar el historial de reservas en este momento."}
              </p>
              {bookingsError === "unavailable" ? (
                <form method="get">
                  {bookingCursor ? (
                    <input
                      type="hidden"
                      name="bookingCursor"
                      value={bookingCursor}
                    />
                  ) : null}
                  <button type="submit" className={buttonLinkClass}>
                    Reintentar
                  </button>
                </form>
              ) : null}
            </div>
          ) : !bookingsPage || bookingsPage.items.length === 0 ? (
            <p className="rounded-lg border border-border bg-background p-4 text-sm text-muted">
              Este cliente todavía no tiene reservas registradas en este
              negocio.
            </p>
          ) : (
            <>
              <ol className="space-y-3">
                {bookingsPage.items.map((booking) => (
                  <li key={booking.id} className={cardClass}>
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-2">
                        <StatusChip status={booking.status} />
                        <span className="font-semibold text-foreground">
                          {booking.service.name}
                        </span>
                      </div>
                      <span className="font-mono text-xs text-muted">
                        {formatDateTime(booking.startAt)}
                      </span>
                    </div>

                    <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted">
                      <span>Profesional: {booking.resource.name}</span>
                      <span>Origen: {bookingOriginLabel(booking.origin)}</span>
                      <span>Precio: {formatPrice(booking.agreedPrice)}</span>
                      <span>
                        Seña: {depositStateLabel(booking.depositState)}
                      </span>
                    </div>

                    {booking.attendeeName ? (
                      <p className="text-xs text-muted">
                        Asistente (reserva para tercero):{" "}
                        <strong className="text-foreground">
                          {booking.attendeeName}
                        </strong>
                      </p>
                    ) : null}
                  </li>
                ))}
              </ol>

              {bookingCursor || bookingsPage.nextCursor ? (
                <nav
                  aria-label="Paginación del historial de reservas"
                  className="flex flex-wrap items-center justify-between gap-2 border-t border-border pt-3"
                >
                  {bookingCursor ? (
                    <Link href={detailPath} className={buttonLinkClass}>
                      Ver más recientes
                    </Link>
                  ) : (
                    <span />
                  )}
                  {bookingsPage.nextCursor ? (
                    <Link
                      href={`${detailPath}?bookingCursor=${encodeURIComponent(bookingsPage.nextCursor)}`}
                      className={buttonLinkClass}
                    >
                      Ver más reservas
                    </Link>
                  ) : null}
                </nav>
              ) : null}
            </>
          )}
        </section>
      </div>
    </>
  );
}
