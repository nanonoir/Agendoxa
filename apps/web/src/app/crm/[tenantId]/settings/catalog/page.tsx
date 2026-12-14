import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { PencilSimpleIcon } from "@phosphor-icons/react/dist/ssr/PencilSimple";
import { PlusIcon } from "@phosphor-icons/react/dist/ssr/Plus";
import { SectionHeader } from "@/components/section-header";
import { ApiHttpError } from "@/lib/api/http-client";
import { catalogEnabled, getCatalogData } from "@/lib/api/mock-catalog";
import { runCatalogAction, type CatalogCommand } from "./catalog-actions";
import {
  CompatibilityForm,
  ResourceForm,
  ServiceForm,
  ToggleActiveForm,
} from "./catalog-forms";

type Props = PageProps<"/crm/[tenantId]/settings/catalog">;

const panelClass = "crm-panel space-y-4";
const cardClass =
  "min-w-0 space-y-3 rounded-xl border border-border bg-background p-4";

export default function CatalogSettingsPage({ params, searchParams }: Props) {
  if (!catalogEnabled()) notFound();

  return (
    <>
      <SectionHeader
        title="Servicios y recursos"
        description="Administrá servicios, recursos exclusivos y compatibilidad sin borrar históricos."
      />
      <Suspense
        fallback={
          <p role="status" className="text-muted">
            Cargando catálogo…
          </p>
        }
      >
        <CatalogContent params={params} searchParams={searchParams} />
      </Suspense>
    </>
  );
}

async function CatalogContent({ params, searchParams }: Props) {
  const { tenantId } = await params;
  const query = await searchParams;
  const rawInclude = Array.isArray(query.includeInactive)
    ? query.includeInactive[0]
    : query.includeInactive;
  const includeInactive = rawInclude === "true";

  let data;
  try {
    data = await getCatalogData(tenantId, includeInactive);
  } catch (error) {
    const status = error instanceof ApiHttpError ? error.status : undefined;
    if (status === 401 || status === 403) {
      return <p role="alert">No tenés permiso para consultar el catálogo.</p>;
    }
    if (status === 404) {
      return <p role="alert">No encontramos el catálogo de este negocio.</p>;
    }
    return (
      <form method="get" className="space-y-3">
        <p role="alert">No pudimos cargar los servicios y recursos.</p>
        <button type="submit" className="crm-button">
          Reintentar
        </button>
      </form>
    );
  }

  const {
    canManage,
    userId,
    services,
    resources,
    allResources,
    compatibleByService,
  } = data;
  const actionFor = (command: CatalogCommand, id = "") =>
    runCatalogAction.bind(null, tenantId, userId, command, id);
  const basePath = `/crm/${tenantId}/settings/catalog`;

  return (
    <div className="animate-enter space-y-6">
      <div className="crm-panel flex flex-wrap items-center justify-between gap-3 text-sm">
        <p className="text-muted">
          {canManage
            ? "Los cambios de precio y las desactivaciones solo afectan a los turnos nuevos."
            : "Solo lectura · Tu rol puede consultar el catálogo, pero no editarlo."}
        </p>
        <Link
          href={includeInactive ? basePath : `${basePath}?includeInactive=true`}
          className="crm-button shrink-0"
        >
          {includeInactive ? "Ocultar inactivos" : "Mostrar inactivos"}
        </Link>
      </div>

      <section aria-labelledby="catalog-services-title" className={panelClass}>
        <div className="space-y-1">
          <h2 id="catalog-services-title" className="text-lg font-semibold">
            Servicios
          </h2>
          <p className="text-sm text-muted">
            Las combinaciones (por ejemplo, «Corte y barba») se configuran como
            un servicio propio con su duración y precio.
          </p>
        </div>

        {canManage ? (
          <details>
            <summary className="crm-button primary">
              <PlusIcon size={18} aria-hidden />
              Nuevo servicio
            </summary>
            <div className="mt-3 rounded-xl border border-border bg-background p-4">
              <ServiceForm
                submitLabel="Crear servicio"
                action={actionFor("createService")}
              />
            </div>
          </details>
        ) : null}

        {services.length === 0 ? (
          <p className="text-sm text-muted">
            {includeInactive
              ? "Todavía no hay servicios cargados."
              : "No hay servicios activos para mostrar."}
          </p>
        ) : (
          <div className="grid items-start gap-3 lg:grid-cols-2">
            {services.map((service) => {
              const compatible = compatibleByService[service.id] ?? [];
              const compatibleIds = new Set(compatible.map((item) => item.id));
              return (
                <article
                  key={service.id}
                  aria-labelledby={`service-title-${service.id}`}
                  className={cardClass}
                >
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="min-w-0 space-y-1">
                      <h3
                        id={`service-title-${service.id}`}
                        className="wrap-anywhere font-semibold text-foreground"
                      >
                        {service.name}
                      </h3>
                      <p className="font-mono text-sm text-muted">
                        {service.durationMinutes} min · $ {service.price}
                      </p>
                    </div>
                    <span
                      className={`shrink-0 rounded-md border border-border px-2.5 py-1 text-xs font-medium ${
                        service.isActive
                          ? "text-status-confirmed"
                          : "text-status-completed"
                      }`}
                    >
                      {service.isActive ? "Activo" : "Inactivo"}
                    </span>
                  </div>

                  {service.description ? (
                    <p className="wrap-anywhere text-sm text-muted">
                      {service.description}
                    </p>
                  ) : null}

                  {canManage && allResources.length > 0 ? (
                    <div className="space-y-2">
                      <CompatibilityForm
                        serviceName={service.name}
                        resources={allResources}
                        linkedIds={[...compatibleIds]}
                        linkAction={actionFor("linkResource", service.id)}
                        unlinkAction={actionFor("unlinkResource", service.id)}
                      />
                      <p className="text-xs text-muted">
                        Solo se puede reservar este servicio con recursos
                        compatibles. Desvincular un recurso no afecta a los
                        turnos agendados.
                      </p>
                    </div>
                  ) : (
                    <div className="space-y-1">
                      <p className="text-xs font-medium text-muted">
                        Recursos compatibles
                      </p>
                      {compatible.length > 0 ? (
                        <ul
                          aria-label={`Recursos compatibles con ${service.name}`}
                          className="flex flex-wrap gap-2"
                        >
                          {compatible.map((resource) => (
                            <li
                              key={resource.id}
                              className="wrap-anywhere rounded-md border border-border bg-surface px-2.5 py-1 text-xs text-foreground"
                            >
                              {resource.name}
                              {!resource.isActive ? " (inactivo)" : ""}
                            </li>
                          ))}
                        </ul>
                      ) : (
                        <p className="text-xs text-muted">
                          Sin recursos vinculados.
                        </p>
                      )}
                      {canManage ? (
                        <p className="text-sm text-muted">
                          Creá un recurso primero para vincularlo.
                        </p>
                      ) : null}
                    </div>
                  )}

                  {canManage ? (
                    <div className="space-y-2 border-t border-border pt-3">
                      <ToggleActiveForm
                        isActive={service.isActive}
                        entityLabel="servicio"
                        name={service.name}
                        action={actionFor("toggleServiceActive", service.id)}
                      />

                      <details>
                        <summary className="crm-button">
                          <PencilSimpleIcon size={18} aria-hidden />
                          Editar servicio
                        </summary>
                        <div className="mt-3">
                          <ServiceForm
                            initial={service}
                            submitLabel="Guardar cambios"
                            action={actionFor("updateService", service.id)}
                          />
                        </div>
                      </details>
                    </div>
                  ) : null}
                </article>
              );
            })}
          </div>
        )}
      </section>

      <section aria-labelledby="catalog-resources-title" className={panelClass}>
        <div className="space-y-1">
          <h2 id="catalog-resources-title" className="text-lg font-semibold">
            Recursos
          </h2>
          <p className="text-sm text-muted">
            Cada recurso se ocupa de forma exclusiva. Un profesional no necesita
            cuenta de usuario en el CRM.
          </p>
        </div>

        {canManage ? (
          <details>
            <summary className="crm-button primary">
              <PlusIcon size={18} aria-hidden />
              Nuevo recurso
            </summary>
            <div className="mt-3 rounded-xl border border-border bg-background p-4">
              <ResourceForm
                submitLabel="Crear recurso"
                action={actionFor("createResource")}
              />
            </div>
          </details>
        ) : null}

        {resources.length === 0 ? (
          <p className="text-sm text-muted">
            {includeInactive
              ? "Todavía no hay recursos cargados."
              : "No hay recursos activos para mostrar."}
          </p>
        ) : (
          <div className="grid items-start gap-3 lg:grid-cols-2">
            {resources.map((resource) => (
              <article
                key={resource.id}
                aria-labelledby={`resource-title-${resource.id}`}
                className={cardClass}
              >
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="min-w-0 space-y-1">
                    <h3
                      id={`resource-title-${resource.id}`}
                      className="wrap-anywhere font-semibold text-foreground"
                    >
                      {resource.name}
                    </h3>
                    <p className="text-sm text-muted">
                      {resource.kind === "PROFESSIONAL"
                        ? "Profesional"
                        : "Espacio físico"}{" "}
                      ·{" "}
                      <span className="font-mono">
                        {resource.preferenceOrder !== null
                          ? `Orden ${resource.preferenceOrder}`
                          : "Sin orden"}
                      </span>
                    </p>
                  </div>
                  <span
                    className={`shrink-0 rounded-md border border-border px-2.5 py-1 text-xs font-medium ${
                      resource.isActive
                        ? "text-status-confirmed"
                        : "text-status-completed"
                    }`}
                  >
                    {resource.isActive ? "Activo" : "Inactivo"}
                  </span>
                </div>

                {canManage ? (
                  <div className="space-y-2 border-t border-border pt-3">
                    <ToggleActiveForm
                      isActive={resource.isActive}
                      entityLabel="recurso"
                      name={resource.name}
                      action={actionFor("toggleResourceActive", resource.id)}
                    />
                    <details>
                      <summary className="crm-button">
                        <PencilSimpleIcon size={18} aria-hidden />
                        Editar recurso
                      </summary>
                      <div className="mt-3">
                        <ResourceForm
                          initial={resource}
                          submitLabel="Guardar cambios"
                          action={actionFor("updateResource", resource.id)}
                        />
                      </div>
                    </details>
                  </div>
                ) : null}
              </article>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
