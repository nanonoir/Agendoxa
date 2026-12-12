import { customerListQuerySchema, type CustomerPage } from "@agendoxa/shared";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { SectionHeader } from "@/components/section-header";
import {
  customersEnabled,
  customersMockEnabled,
  getCustomerPermissions,
  listCustomers,
  type CustomerPermissions,
} from "@/lib/api/customers";
import { ApiHttpError } from "@/lib/api/http-client";
import { runCustomerAction } from "./customer-actions";
import {
  formatCustomerName,
  restrictionChipClass,
  restrictionLabel,
} from "./customer-copy";
import { CreateCustomerForm } from "./customer-forms";
import CustomersLoading from "./loading";

type Props = PageProps<"/crm/[tenantId]/customers">;

const panelClass =
  "space-y-4 rounded-xl border border-border bg-surface p-4 sm:p-6";
const buttonLinkClass =
  "press inline-flex min-h-11 items-center justify-center rounded-md border border-border bg-background px-3 text-sm font-medium text-foreground hover:border-accent";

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
        <div role="alert" className={panelClass}>
          {status === 401 || status === 403 ? (
            <p>No tenés permiso para consultar los clientes de este negocio.</p>
          ) : status === 404 ? (
            <p>No encontramos los clientes de este negocio.</p>
          ) : (
            <form method="get" className="space-y-3">
              <p>No pudimos cargar el listado de clientes.</p>
              {effectiveQuery ? (
                <input type="hidden" name="query" value={effectiveQuery} />
              ) : null}
              <button type="submit" className={buttonLinkClass}>
                Reintentar
              </button>
            </form>
          )}
        </div>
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

  return (
    <>
      <SectionHeader
        title="Clientes"
        description="Buscá por nombre o prefijo telefónico y consultá indicadores y restricciones."
      />
      <div className="animate-enter space-y-5">
        {!permissions.canManage && !permissions.canRestrict ? (
          <p className="rounded-xl border border-border bg-surface px-4 py-3 text-sm text-muted">
            {customersMockEnabled()
              ? "Solo lectura · Tu rol puede consultar clientes, indicadores e historial."
              : "Solo lectura · Podés consultar clientes, indicadores e historial."}
          </p>
        ) : null}

        <section aria-label="Búsqueda de clientes" className={panelClass}>
          <form method="get" action={basePath} className="space-y-2">
            <label
              htmlFor="customers-search"
              className="block text-sm font-medium text-foreground"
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
                className="min-h-11 min-w-52 flex-1 rounded-md border border-border bg-background px-3 py-2 text-sm text-foreground"
              />
              {rawLimit && effectiveLimit !== 25 ? (
                <input
                  type="hidden"
                  name="limit"
                  value={String(effectiveLimit)}
                />
              ) : null}
              <button
                type="submit"
                className="press inline-flex min-h-11 items-center rounded-md bg-accent px-4 text-sm font-semibold text-background"
              >
                Buscar
              </button>
              {rawQuery ? (
                <Link href={basePath} className={buttonLinkClass}>
                  Limpiar
                </Link>
              ) : null}
            </div>
            <p className="text-xs text-muted">
              Ingresá al menos 2 caracteres para buscar por nombre o empezá con{" "}
              <code className="font-mono">+</code> para buscar por prefijo
              telefónico E.164. Los clientes nunca se fusionan por nombre
              (BR-CLI-05).
            </p>
            {queryTooShort ? (
              <p role="status" className="text-xs text-status-no-show">
                Ingresá al menos 2 caracteres para aplicar la búsqueda; se
                muestra el listado general.
              </p>
            ) : null}
            {queryTooLong ? (
              <p role="status" className="text-xs text-status-no-show">
                La búsqueda no puede superar los 100 caracteres.
              </p>
            ) : null}
          </form>
        </section>

        {permissions.canManage ? (
          <details className="rounded-xl border border-border bg-surface p-4 sm:p-6">
            <summary className="cursor-pointer py-1 text-sm font-semibold text-foreground">
              Nuevo cliente
            </summary>
            <div className="mt-4">
              <CreateCustomerForm
                tenantId={tenantId}
                action={runCustomerAction.bind(
                  null,
                  tenantId,
                  "createCustomer",
                  "",
                )}
              />
            </div>
          </details>
        ) : null}

        <section
          aria-labelledby="customers-list-heading"
          className={panelClass}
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
            <div className="space-y-2 rounded-lg border border-border bg-background p-4 text-sm text-muted">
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
            <ul className="space-y-3">
              {page.items.map((customer) => {
                const isAnonymized =
                  customer.fullName === null && customer.phone === null;
                return (
                  <li key={customer.id}>
                    <Link
                      href={`${basePath}/${customer.id}`}
                      className="press block rounded-lg border border-border bg-background p-4 hover:border-accent"
                    >
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <div className="min-w-0 space-y-1">
                          <p className="truncate font-semibold text-foreground">
                            {formatCustomerName(customer.fullName)}
                          </p>
                          <p className="text-sm text-muted">
                            {customer.phone ? (
                              <span className="font-mono">
                                {customer.phone}
                              </span>
                            ) : isAnonymized ? (
                              "Datos personales eliminados"
                            ) : (
                              "Sin teléfono · sin avisos automáticos"
                            )}
                          </p>
                        </div>
                        <div className="flex flex-wrap items-center gap-1.5">
                          {customer.currentRestriction ? (
                            <span
                              className={`inline-flex items-center rounded-sm px-2 py-0.5 text-xs font-medium ${restrictionChipClass(customer.currentRestriction)}`}
                            >
                              {restrictionLabel(customer.currentRestriction)}
                            </span>
                          ) : null}
                          {customer.problematic ? (
                            <span className="inline-flex items-center rounded-sm border border-status-no-show/50 bg-status-no-show/10 px-2 py-0.5 text-xs font-medium text-foreground">
                              2+ ausencias
                            </span>
                          ) : null}
                        </div>
                      </div>
                      {customer.currentRestriction === "BLOCKED" ? (
                        <p className="mt-2 text-xs text-status-no-show">
                          Bloqueado por WhatsApp (BR-CLI-09) · Abrí la ficha
                          para ver la advertencia operativa y el historial.
                        </p>
                      ) : null}
                    </Link>
                  </li>
                );
              })}
            </ul>
          )}

          {effectiveCursor || page.nextCursor ? (
            <nav
              aria-label="Paginación de clientes"
              className="flex flex-wrap items-center justify-between gap-2 border-t border-border pt-3"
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
    </>
  );
}
