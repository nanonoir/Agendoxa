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
  initials,
  restrictionChipBase,
  restrictionChipClass,
  restrictionLabel,
} from "../customer-copy";
import {
  ApplyRestrictionForm,
  RemoveRestrictionForm,
  UpdateCustomerForm,
} from "../customer-forms";
import { bookingTones } from "../../booking-tone";
import CustomerDetailLoading from "./loading";

type Props = PageProps<"/crm/[tenantId]/customers/[customerId]">;

const panelClass =
  "space-y-4 rounded-xl border border-border bg-surface p-4 sm:p-6";
// Collapsible blocks (forms, history) separated by dividers inside a panel.
const detailsClass = "group";
const summaryClass =
  "flex min-h-12 cursor-pointer list-none items-center justify-between gap-2 text-sm font-semibold text-foreground [&::-webkit-details-marker]:hidden";
const buttonLinkClass =
  "press inline-flex min-h-11 items-center justify-center gap-1.5 rounded-[10px] border border-input bg-surface px-4 text-sm font-medium text-foreground hover:border-accent";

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

  // Full width from lg (data-crm-wide). The summary column comes first in
  // the DOM, so it reads first on mobile; from lg it sits on the right.
  // Rule codes (BR-xxx) and membership ids stay out of the visible text, in
  // title attributes; lists inside a panel use dividers, not nested cards.
  const restriction = customer.currentRestriction;
  return (
    <div data-crm-wide className="flex flex-col gap-6">
      <Link href={listPath} className={`${buttonLinkClass} self-start`}>
        <svg
          aria-hidden="true"
          viewBox="0 0 24 24"
          width="18"
          height="18"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <path d="M15 6l-6 6 6 6" />
        </svg>
        Volver a clientes
      </Link>

      <div className="flex flex-wrap items-center gap-4">
        <span
          aria-hidden="true"
          className="grid size-14 shrink-0 place-items-center rounded-full border border-border bg-surface text-lg font-semibold text-foreground"
        >
          {initials(customer.fullName)}
        </span>
        <div className="min-w-0 flex-1">
          <SectionHeader
            title={formatCustomerName(customer.fullName)}
            description={
              customer.phone
                ? `Teléfono ${customer.phone} · Alta ${formatDateTime(customer.createdAt)}`
                : `Sin teléfono registrado · Alta ${formatDateTime(customer.createdAt)}`
            }
          />
        </div>
        {/* Below sm the restriction box right under the header says it. */}
        <span
          className={`${restrictionChipBase} ${restrictionChipClass(restriction)} max-sm:hidden`}
        >
          {restriction ? restrictionLabel(restriction) : "Sin restricción"}
        </span>
      </div>

      <div className="animate-enter grid gap-5 lg:grid-cols-[minmax(0,1fr)_24rem] lg:items-start">
        <div className="flex flex-col gap-5 lg:col-start-2 lg:row-start-1">
          {restriction === "BLOCKED" ? (
            <aside
              role="status"
              aria-label="Advertencia de cliente bloqueado"
              title="BLOCKED · BR-CLI-09"
              className="space-y-2 rounded-xl border border-status-no-show/35 bg-status-no-show/12 p-4 sm:p-5"
            >
              <h2 className="font-semibold text-foreground">
                Cliente con bloqueo activo
              </h2>
              <p className="text-sm text-muted">
                {permissions.canCreateBooking
                  ? "Podés darle un turno excepcional desde el CRM confirmando la advertencia. El bloqueo sigue vigente."
                  : "Solo quien puede crear turnos puede darle uno excepcional desde el CRM. El bloqueo sigue vigente."}
              </p>
            </aside>
          ) : restriction === "FULL_PREPAYMENT" ? (
            <aside
              role="status"
              aria-label="Restricción de pago total requerido"
              title="FULL_PREPAYMENT · BR-SEN-04 · BR-CLI-09"
              className="space-y-2 rounded-xl border border-status-hold/35 bg-status-hold/12 p-4 sm:p-5"
            >
              <h2 className="font-semibold text-foreground">
                Pago total requerido (100%)
              </h2>
              <p className="text-sm text-muted">
                Esta restricción exige el pago total. La versión actual del CRM
                rechaza el alta de turnos mientras esté activa.
              </p>
            </aside>
          ) : (
            <div className="rounded-xl border border-status-confirmed/35 bg-status-confirmed/12 p-4 text-sm font-semibold text-foreground sm:p-5">
              Sin restricción activa
            </div>
          )}

          {customer.deletionStatus !== "NONE" ? (
            <div
              role="status"
              title={
                customer.deletionStatus === "EXECUTED" ? "BR-DAT-03" : undefined
              }
              className="rounded-xl border border-border bg-surface px-4 py-3 text-sm text-muted"
            >
              <strong className="text-foreground">
                {deletionStatusLabel(customer.deletionStatus)}
              </strong>
              {customer.deletionStatus === "REQUESTED" && customer.deletionDueAt
                ? ` · Fecha límite: ${formatDateTime(customer.deletionDueAt)}.`
                : " · Se conserva el historial sin nombre ni teléfono."}
            </div>
          ) : null}

          <section
            aria-labelledby="customer-indicators-heading"
            title="BR-CLI-07 · BR-CLI-12"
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
                Informativos: no aplican sanciones automáticas.
              </p>
            </div>
            <dl className="divide-y divide-border text-sm">
              {[
                ["Ausencias", customer.indicators.noShowCount],
                [
                  "Cancelaciones tardías",
                  customer.indicators.lateCancellationCount,
                ],
                [
                  "Reprogramaciones tardías",
                  customer.indicators.lateRescheduleCount,
                ],
              ].map(([label, value]) => (
                <div
                  key={label}
                  className="flex items-center justify-between gap-3 py-3 first:pt-0 last:pb-0"
                >
                  <dt className="text-muted">{label}</dt>
                  <dd className="font-mono text-2xl leading-none font-medium text-foreground">
                    {value}
                  </dd>
                </div>
              ))}
            </dl>
            <p className="text-xs text-muted">
              {customer.indicators.problematic ? (
                <span className="mr-1.5 inline-flex items-center rounded-full border border-status-no-show/50 bg-status-no-show/10 px-2 py-0.5 font-semibold text-foreground">
                  2+ ausencias
                </span>
              ) : null}
              Los cambios tardíos no cuentan como ausencias.
            </p>
          </section>

          <section
            aria-labelledby="customer-profile-heading"
            title="BR-CLI-02"
            className={panelClass}
          >
            <div className="space-y-1">
              <h2
                id="customer-profile-heading"
                className="text-lg font-semibold"
              >
                Datos del cliente
              </h2>
              <p className="text-sm text-muted">
                Preferencias de contacto de este negocio, solo lectura.
              </p>
            </div>
            <dl className="divide-y divide-border text-sm">
              {[
                [
                  "Recordatorios",
                  contactPreferenceLabel(customer.reminderPreference),
                ],
                [
                  "Lista de espera",
                  contactPreferenceLabel(customer.waitlistPreference),
                ],
                [
                  "Estado de eliminación",
                  deletionStatusLabel(customer.deletionStatus),
                ],
              ].map(([label, value]) => (
                <div
                  key={label}
                  className="flex items-center justify-between gap-3 py-3 first:pt-0 last:pb-0"
                >
                  <dt className="text-muted">{label}</dt>
                  <dd className="text-right font-medium text-foreground">
                    {value}
                  </dd>
                </div>
              ))}
            </dl>
            {permissions.canManage ? (
              <details className={detailsClass}>
                <summary className={summaryClass}>
                  Editar datos{" "}
                  <span
                    aria-hidden="true"
                    className="text-lg leading-none font-normal text-muted transition-transform group-open:rotate-45"
                  >
                    +
                  </span>
                </summary>
                <div className="pt-3">
                  <UpdateCustomerForm
                    initialFullName={customer.fullName}
                    initialPhone={customer.phone}
                    action={runCustomerAction.bind(
                      null,
                      tenantId,
                      "updateCustomer",
                      customer.id,
                      permissions.userId,
                    )}
                  />
                </div>
              </details>
            ) : (
              <p className="text-xs text-muted">
                Tu rol no tiene permiso{" "}
                <code className="font-mono">customers.manage</code> para editar
                datos de clientes.
              </p>
            )}
          </section>
        </div>

        <div className="flex min-w-0 flex-col gap-5 lg:col-start-1 lg:row-start-1">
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
              <p className="text-sm text-muted">Desde la más reciente.</p>
            </div>

            {bookingsError ? (
              <div role="alert" className="space-y-3 text-sm">
                <p className="text-foreground">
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
              <p className="text-sm text-muted">
                Este cliente todavía no tiene reservas registradas en este
                negocio.
              </p>
            ) : (
              <>
                <ol className="divide-y divide-border">
                  {bookingsPage.items.map((booking) => (
                    <li
                      key={booking.id}
                      className="space-y-1.5 py-3 first:pt-0 last:pb-0"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex min-w-0 flex-wrap items-center gap-2">
                          <StatusChip status={booking.status} />
                          <span className="font-semibold text-foreground">
                            {booking.service.name}
                          </span>
                        </div>
                        <span
                          className={`font-mono text-xs font-medium ${bookingTones[booking.status].text}`}
                        >
                          {formatDateTime(booking.startAt)}
                        </span>
                      </div>
                      <p className="flex flex-wrap gap-x-3 gap-y-1 text-xs text-muted">
                        <span>{booking.resource.name}</span>
                        <span>{bookingOriginLabel(booking.origin)}</span>
                        <span>{formatPrice(booking.agreedPrice)}</span>
                        <span>
                          Seña: {depositStateLabel(booking.depositState)}
                        </span>
                      </p>
                      {booking.attendeeName ? (
                        <p className="text-xs text-muted">
                          Asiste:{" "}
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

          <section
            aria-labelledby="customer-restrictions-heading"
            className={panelClass}
          >
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <h2
                id="customer-restrictions-heading"
                className="text-lg font-semibold"
              >
                Restricciones
              </h2>
              <p className="text-xs text-muted">
                Estado actual:{" "}
                <strong className="text-foreground">
                  {restriction
                    ? restrictionLabel(restriction)
                    : "Sin restricción activa"}
                </strong>
              </p>
            </div>

            <div className="divide-y divide-border border-y border-border">
              {permissions.canRestrict ? (
                <>
                  <details className={detailsClass}>
                    <summary className={summaryClass}>
                      {restriction
                        ? "Reemplazar restricción activa"
                        : "Aplicar restricción"}
                      <span
                        aria-hidden="true"
                        className="text-lg leading-none font-normal text-muted transition-transform group-open:rotate-45"
                      >
                        +
                      </span>
                    </summary>
                    <div className="pb-4">
                      <ApplyRestrictionForm
                        currentRestriction={restriction}
                        action={runCustomerAction.bind(
                          null,
                          tenantId,
                          "applyRestriction",
                          customer.id,
                          permissions.userId,
                        )}
                      />
                    </div>
                  </details>
                  {/* Only when there is something to remove. */}
                  {restriction ? (
                    <details className={detailsClass}>
                      <summary className={summaryClass}>
                        Quitar restricción activa
                        <span
                          aria-hidden="true"
                          className="text-lg leading-none font-normal text-muted transition-transform group-open:rotate-45"
                        >
                          +
                        </span>
                      </summary>
                      <div className="pb-4">
                        <RemoveRestrictionForm
                          action={runCustomerAction.bind(
                            null,
                            tenantId,
                            "removeRestriction",
                            customer.id,
                            permissions.userId,
                          )}
                        />
                      </div>
                    </details>
                  ) : null}
                </>
              ) : null}

              <details className={detailsClass}>
                <summary className={summaryClass}>
                  Historial de restricciones ({restrictions.items.length})
                  <span
                    aria-hidden="true"
                    className="text-lg leading-none font-normal text-muted transition-transform group-open:rotate-45"
                  >
                    +
                  </span>
                </summary>
                {restrictions.items.length === 0 ? (
                  <p className="pb-4 text-sm text-muted">
                    Este cliente no tiene restricciones registradas en su
                    historial.
                  </p>
                ) : (
                  <ol className="divide-y divide-border pb-1">
                    {restrictions.items.map((item) => (
                      <li
                        key={item.id}
                        title={[
                          `Aplicada por membresía ${item.appliedByMembershipId}`,
                          item.removedByMembershipId
                            ? `Retirada por membresía ${item.removedByMembershipId}`
                            : null,
                        ]
                          .filter(Boolean)
                          .join(" · ")}
                        className="space-y-1.5 py-3"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex flex-wrap items-center gap-2">
                            <span
                              className={`${restrictionChipBase} ${restrictionChipClass(item.kind)}`}
                            >
                              {restrictionLabel(item.kind)}
                            </span>
                            <span className="text-xs text-muted">
                              {item.effectiveTo === null
                                ? "Activa"
                                : "Finalizada"}
                            </span>
                          </div>
                          <span className="font-mono text-xs text-muted">
                            {formatDateTime(item.effectiveFrom)}
                            {item.effectiveTo
                              ? ` – ${formatDateTime(item.effectiveTo)}`
                              : ""}
                          </span>
                        </div>
                        <p className="text-sm text-foreground">
                          <span className="text-muted">Motivo: </span>
                          {item.reason}
                        </p>
                        {item.removalReason ? (
                          <p className="text-sm text-foreground">
                            <span className="text-muted">
                              Motivo de retiro:{" "}
                            </span>
                            {item.removalReason}
                          </p>
                        ) : null}
                      </li>
                    ))}
                  </ol>
                )}
              </details>
            </div>
            {!permissions.canRestrict ? (
              <p className="text-xs text-muted">
                Tu rol no tiene permiso{" "}
                <code className="font-mono">customers.restrict</code> para
                aplicar o quitar restricciones.
              </p>
            ) : null}
          </section>
        </div>
      </div>
    </div>
  );
}
