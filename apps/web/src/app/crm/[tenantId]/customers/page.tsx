import {
  customerListQuerySchema,
  type CustomerPage,
  type CustomerSummary,
  type RestrictionKind,
} from "@agendoxa/shared";
import Link from "next/link";
import Image from "next/image";
import { MagnifyingGlassIcon } from "@phosphor-icons/react/dist/ssr/MagnifyingGlass";
import { UserPlusIcon } from "@phosphor-icons/react/dist/ssr/UserPlus";
import { CaretRightIcon } from "@phosphor-icons/react/dist/ssr/CaretRight";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { CrmAlert } from "@/components/crm-alert";
import { SectionHeader } from "@/components/section-header";
import {
  customersEnabled,
  getCustomerPermissions,
  listCustomers,
  type CustomerPermissions,
} from "@/lib/api/customers";
import { ApiHttpError } from "@/lib/api/http-client";
import { runCustomerAction } from "./customer-actions";
import {
  formatCustomerName,
  initials,
  restrictionChipBase,
  restrictionChipClass,
  restrictionLabel,
} from "./customer-copy";
import { CreateCustomerForm } from "./customer-forms";
import CustomersLoading from "./loading";

type Props = PageProps<"/crm/[tenantId]/customers">;

const panelClass = "crm-panel space-y-4";
const buttonLinkClass = "crm-button";

const first = (value: string | string[] | undefined) =>
  Array.isArray(value) ? value[0] : value;

export default async function CustomersPage({ params, searchParams }: Props) {
  if (!customersEnabled()) notFound();
  const query = await searchParams;
  const suspenseKey = `${first(query.query) ?? ""}:${first(query.cursor) ?? ""}:${first(query.limit) ?? ""}`;

  return (
    <Suspense key={suspenseKey} fallback={<CustomersLoading />}>
      <CustomersContent params={params} searchParams={searchParams} />
    </Suspense>
  );
}

async function CustomersContent({ params, searchParams }: Props) {
  const { tenantId } = await params;
  const rawParams = await searchParams;
  const rawQuery = (first(rawParams.query) ?? "").trim();
  const rawCursor = first(rawParams.cursor)?.trim() || undefined;
  const rawLimit = first(rawParams.limit)?.trim() || undefined;

  const queryTooShort = rawQuery.length > 0 && Array.from(rawQuery).length < 2;
  const queryTooLong = Array.from(rawQuery).length > 100;
  const parsedQuery = customerListQuerySchema.safeParse({
    ...(rawQuery.length >= 2 && !queryTooLong ? { query: rawQuery } : {}),
    ...(rawCursor ? { cursor: rawCursor } : {}),
    ...(rawLimit ? { limit: rawLimit } : {}),
  });

  const effectiveQuery = parsedQuery.success
    ? parsedQuery.data.query
    : undefined;
  const effectiveCursor = parsedQuery.success
    ? parsedQuery.data.cursor
    : undefined;
  const effectiveLimit = parsedQuery.success ? parsedQuery.data.limit : 25;

  let permissions: CustomerPermissions;
  let page: CustomerPage;
  try {
    [permissions, page] = await Promise.all([
      getCustomerPermissions(tenantId),
      listCustomers(tenantId, {
        query: effectiveQuery,
        cursor: effectiveCursor,
        limit: effectiveLimit,
      }),
    ]);
  } catch (error) {
    const status = error instanceof ApiHttpError ? error.status : undefined;
    return (
      <>
        <SectionHeader
          title="Clientes"
          description="Buscá clientes del negocio y consultá sus indicadores y restricciones."
        />
        {status === 401 || status === 403 ? (
          <CrmAlert>
            <p>No tenés permiso para consultar los clientes de este negocio.</p>
          </CrmAlert>
        ) : status === 404 ? (
          <CrmAlert variant="warning">
            <p>No encontramos los clientes de este negocio.</p>
          </CrmAlert>
        ) : (
          <form method="get" noValidate>
            {effectiveQuery ? (
              <input type="hidden" name="query" value={effectiveQuery} />
            ) : null}
            <CrmAlert
              actions={
                <button type="submit" className={buttonLinkClass}>
                  Reintentar
                </button>
              }
            >
              <p>No pudimos cargar el listado de clientes.</p>
            </CrmAlert>
          </form>
        )}
      </>
    );
  }

  const basePath = `/crm/${tenantId}/customers`;
  const buildHref = (nextCursor?: string | null) => {
    const nextParams = new URLSearchParams();
    if (effectiveQuery) nextParams.set("query", effectiveQuery);
    if (rawLimit && effectiveLimit !== 25) {
      nextParams.set("limit", String(effectiveLimit));
    }
    if (nextCursor) nextParams.set("cursor", nextCursor);
    const qs = nextParams.toString();
    return qs ? `${basePath}?${qs}` : basePath;
  };

  const listQuery = buildHref(effectiveCursor).slice(basePath.length);
  return (
    <div data-crm-wide className="mx-auto flex w-full max-w-7xl flex-col gap-5">
      <SectionHeader
        title="Clientes"
        description="Consultá datos de contacto, historial de turnos y restricciones."
      />
      <div className="animate-enter flex flex-col gap-5">
        {!permissions.canManage && !permissions.canRestrict ? (
          <p className="rounded-xl border border-border bg-surface px-4 py-3 text-sm text-muted">
            Solo lectura · Tu rol puede consultar clientes, indicadores e
            historial.
          </p>
        ) : null}

        <div className="crm-panel flex flex-wrap items-start gap-4">
          <section
            aria-label="Búsqueda de clientes"
            className="min-w-0 flex-[1_1_26rem]"
          >
            <form
              method="get"
              action={basePath}
              noValidate
              className="space-y-2"
            >
              <label
                htmlFor="customers-search"
                className="block text-sm font-medium text-muted"
              >
                Buscar por nombre o teléfono
              </label>
              <div className="flex flex-wrap gap-2">
                <input
                  id="customers-search"
                  name="query"
                  type="search"
                  defaultValue={rawQuery}
                  maxLength={100}
                  placeholder="Ej. Lucía o +5493794..."
                  className="crm-field flex-[1_1_14rem]"
                  aria-describedby="customer-search-hint"
                />
                {rawLimit && effectiveLimit !== 25 ? (
                  <input
                    type="hidden"
                    name="limit"
                    value={String(effectiveLimit)}
                  />
                ) : null}
                <button type="submit" className="crm-button primary">
                  <MagnifyingGlassIcon size={20} aria-hidden /> Buscar
                </button>
                {rawQuery ? (
                  <Link href={basePath} className={buttonLinkClass}>
                    Limpiar
                  </Link>
                ) : null}
              </div>
              <p id="customer-search-hint" className="text-sm text-muted">
                Escribí al menos dos letras o el inicio del teléfono con + y
                código de país.
              </p>
              {queryTooShort ? (
                <CrmAlert variant="warning">
                  <p>
                    Ingresá al menos 2 caracteres para aplicar la búsqueda; se
                    muestra el listado general.
                  </p>
                </CrmAlert>
              ) : null}
              {queryTooLong ? (
                <CrmAlert variant="warning">
                  <p>La búsqueda no puede superar los 100 caracteres.</p>
                </CrmAlert>
              ) : null}
            </form>
          </section>

          {permissions.canManage ? (
            <details className="min-w-0 open:w-full lg:not-open:mt-7">
              <summary className="crm-button">
                <UserPlusIcon size={20} aria-hidden /> Nuevo cliente
              </summary>
              <div className="mt-4">
                <CreateCustomerForm
                  tenantId={tenantId}
                  action={runCustomerAction.bind(
                    null,
                    tenantId,
                    "createCustomer",
                    "",
                    permissions.userId,
                  )}
                />
              </div>
            </details>
          ) : null}
        </div>
        <section
          aria-labelledby="customers-list-heading"
          className="flex flex-col gap-4"
        >
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <h2 id="customers-list-heading" className="text-lg font-semibold">
              {effectiveQuery
                ? `Resultados para «${effectiveQuery}»`
                : "Clientes registrados"}
            </h2>
            <p className="text-xs text-muted">
              {page.items.length === 1
                ? "1 cliente en esta página"
                : `${page.items.length} clientes en esta página`}
            </p>
          </div>

          {page.items.length === 0 ? (
            <div
              className={`${panelClass} grid justify-items-center text-center text-sm text-muted wrap-anywhere`}
            >
              <Image
                src={
                  effectiveQuery
                    ? "/doxa-agent/states/doxa-searching.webp"
                    : "/doxa-agent/states/doxa-waving.webp"
                }
                alt=""
                width={104}
                height={104}
              />
              <p>
                {effectiveQuery
                  ? `No encontramos clientes que coincidan con «${effectiveQuery}».`
                  : "Todavía no hay clientes registrados en este negocio."}
              </p>
              {effectiveQuery ? (
                <Link href={basePath} className={buttonLinkClass}>
                  Ver todos los clientes
                </Link>
              ) : null}
            </div>
          ) : (
            <>
              {/* Mobile: one card per customer. */}
              <ul className="space-y-2 md:hidden">
                {page.items.map((customer) => (
                  <li key={customer.id}>
                    <Link
                      href={`${basePath}/${customer.id}${listQuery}`}
                      className="press block space-y-2 rounded-xl border border-border bg-surface p-4 hover:border-accent"
                    >
                      <span className="flex flex-wrap items-center justify-between gap-2">
                        <span className="min-w-0 font-semibold text-foreground wrap-anywhere">
                          {formatCustomerName(customer.fullName)}
                        </span>
                        <RestrictionChip kind={customer.currentRestriction} />
                      </span>
                      <span className="block text-sm text-muted">
                        <PhoneText customer={customer} />
                      </span>
                      <CustomerFlags customer={customer} />
                    </Link>
                  </li>
                ))}
              </ul>

              {/* Desktop: a table; the name links to the detail. */}
              <div className="hidden overflow-hidden rounded-xl border border-border bg-surface md:block">
                <table
                  aria-labelledby="customers-list-heading"
                  className="w-full text-sm"
                >
                  <thead className="border-b border-border bg-bar">
                    <tr>
                      {["Cliente", "Teléfono", "Restricción"].map((label) => (
                        <th
                          key={label}
                          scope="col"
                          className="px-4 py-3 text-left text-xs font-medium tracking-wide text-muted uppercase"
                        >
                          {label}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {page.items.map((customer) => (
                      <tr
                        key={customer.id}
                        className="border-b border-border last:border-0 hover:bg-background/60"
                      >
                        <td className="px-4 py-3.5 align-middle">
                          <Link
                            href={`${basePath}/${customer.id}${listQuery}`}
                            className="inline-flex min-h-11 items-center gap-3 rounded-lg font-semibold text-foreground wrap-anywhere hover:text-accent"
                          >
                            <span
                              aria-hidden="true"
                              className="grid size-8 shrink-0 place-items-center rounded-full bg-border text-xs font-semibold"
                            >
                              {initials(customer.fullName)}
                            </span>
                            {formatCustomerName(customer.fullName)}
                            <CaretRightIcon
                              size={16}
                              className="shrink-0 text-accent"
                              aria-hidden
                            />
                          </Link>
                          <CustomerFlags customer={customer} />
                        </td>
                        <td className="px-4 py-3.5 align-middle text-muted">
                          <PhoneText customer={customer} />
                        </td>
                        <td className="px-4 py-3.5 align-middle">
                          <RestrictionChip kind={customer.currentRestriction} />
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          )}

          {effectiveCursor || page.nextCursor ? (
            <nav
              aria-label="Paginación de clientes"
              className="flex flex-wrap items-center justify-between gap-2"
            >
              {effectiveCursor ? (
                <Link href={buildHref(null)} className={buttonLinkClass}>
                  Volver al inicio
                </Link>
              ) : (
                <span />
              )}
              {page.nextCursor ? (
                <Link
                  href={buildHref(page.nextCursor)}
                  className={buttonLinkClass}
                >
                  Siguiente página
                </Link>
              ) : null}
            </nav>
          ) : null}
        </section>
      </div>
    </div>
  );
}

function RestrictionChip({ kind }: { kind: RestrictionKind | null }) {
  return (
    <span className={`${restrictionChipBase} ${restrictionChipClass(kind)}`}>
      {kind ? restrictionLabel(kind) : "Sin restricción"}
    </span>
  );
}

function PhoneText({ customer }: { customer: CustomerSummary }) {
  if (customer.phone)
    return <span className="font-mono">{customer.phone}</span>;
  return customer.fullName === null
    ? "Datos personales eliminados"
    : "Sin teléfono · sin avisos automáticos";
}

// The no-show flag and the blocked hint, under the name.
function CustomerFlags({ customer }: { customer: CustomerSummary }) {
  if (!customer.problematic && customer.currentRestriction !== "BLOCKED")
    return null;
  return (
    <span className="mt-1 flex flex-wrap items-center gap-1.5 text-xs">
      {customer.problematic ? (
        <span className="inline-flex items-center rounded-full border border-status-no-show/50 bg-status-no-show/10 px-2 py-0.5 font-medium text-foreground">
          2+ ausencias
        </span>
      ) : null}
      {customer.currentRestriction === "BLOCKED" ? (
        <span className="text-status-no-show">
          Bloqueado · Abrí la ficha para ver la advertencia operativa y el
          historial.
        </span>
      ) : null}
    </span>
  );
}
