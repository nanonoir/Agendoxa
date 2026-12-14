"use client";

import { usePathname, useRouter } from "next/navigation";
import { useState, useTransition, type FormEvent, type ReactNode } from "react";
import { ArrowClockwiseIcon } from "@phosphor-icons/react/dist/ssr/ArrowClockwise";
import { FunnelIcon } from "@phosphor-icons/react/dist/ssr/Funnel";
import { CrmAlert } from "@/components/crm-alert";
import { policyScopes, type PolicyScope } from "@/lib/api/policy-contract.mjs";
import { CrmSelect } from "../../CrmSelect";
import { policyScopeLabels } from "./policy-copy";

type CatalogOption = { id: string; name: string };

export function PolicyFilters({
  scope,
  serviceId,
  resourceId,
  services,
  resources,
  loadResourcesAction,
  children,
}: {
  scope: PolicyScope;
  serviceId?: string;
  resourceId?: string;
  services: CatalogOption[];
  resources: CatalogOption[];
  loadResourcesAction: (serviceId: string) => Promise<CatalogOption[] | null>;
  children: ReactNode;
}) {
  const pathname = usePathname();
  const router = useRouter();
  const [applying, startNavigation] = useTransition();
  const [loadingResources, startLoadingResources] = useTransition();
  const [draftScope, setDraftScope] = useState<string>(scope);
  const [draftService, setDraftService] = useState(serviceId ?? "");
  const [draftResource, setDraftResource] = useState(resourceId ?? "");
  const [resourceOptions, setResourceOptions] = useState(resources);
  const [resourceError, setResourceError] = useState(false);
  const selectionChanged =
    draftScope !== scope ||
    draftService !== (serviceId ?? "") ||
    draftResource !== (resourceId ?? "");

  function changeService(id: string) {
    setDraftService(id);
    setResourceError(false);
    setResourceOptions([]);
    startLoadingResources(async () => {
      const options = await loadResourcesAction(id).catch(() => null);
      if (!options) {
        setResourceError(true);
        return;
      }
      setResourceOptions(options);
      setDraftResource((previous) =>
        options.some((item) => item.id === previous) ? previous : "",
      );
    });
  }

  function apply(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (applying || loadingResources || resourceError) return;
    const query = new URLSearchParams({ scope: draftScope });
    if (draftService) query.set("service", draftService);
    if (draftResource) query.set("resource", draftResource);
    startNavigation(() =>
      router.push(`${pathname}?${query}`, { scroll: false }),
    );
  }

  return (
    <>
      <form
        method="get"
        noValidate
        onSubmit={apply}
        className="crm-panel min-w-0"
      >
        <fieldset
          disabled={applying || loadingResources}
          className="grid items-end gap-3 sm:grid-cols-3"
        >
          <div className="grid min-w-0 gap-1 text-sm">
            <span aria-hidden="true">Ámbito de edición</span>
            <CrmSelect
              label="Ámbito de edición"
              name="scope"
              value={draftScope}
              disabled={applying || loadingResources}
              options={policyScopes.map((item) => ({
                value: item,
                label: policyScopeLabels[item],
              }))}
              onValueChange={setDraftScope}
            />
          </div>
          <div className="grid min-w-0 gap-1 text-sm">
            <span aria-hidden="true">Servicio</span>
            <CrmSelect
              label="Servicio"
              name="service"
              value={draftService}
              disabled={applying || loadingResources || !services.length}
              options={[
                ...(draftService
                  ? []
                  : [
                      {
                        value: "",
                        label: services.length
                          ? "Elegí un servicio"
                          : "Sin servicios disponibles",
                        disabled: true,
                      },
                    ]),
                ...services.map(({ id, name }) => ({ value: id, label: name })),
              ]}
              onValueChange={changeService}
            />
          </div>
          <div className="grid min-w-0 gap-1 text-sm">
            <span aria-hidden="true">Recurso compatible</span>
            <CrmSelect
              label="Recurso compatible"
              name="resource"
              value={draftResource}
              disabled={applying || loadingResources || !resourceOptions.length}
              options={[
                {
                  value: "",
                  label: loadingResources
                    ? "Cargando recursos…"
                    : resourceOptions.length
                      ? "Elegí un recurso"
                      : "Sin recursos compatibles",
                },
                ...resourceOptions.map(({ id, name }) => ({
                  value: id,
                  label: name,
                })),
              ]}
              onValueChange={setDraftResource}
            />
          </div>
          <div>
            <button
              type="submit"
              disabled={resourceError}
              className="crm-button"
            >
              <FunnelIcon aria-hidden="true" size={18} />
              Ver políticas
            </button>
          </div>
        </fieldset>
      </form>

      {resourceError ? (
        <CrmAlert
          actions={
            <button
              type="button"
              onClick={() => changeService(draftService)}
              className="crm-button"
            >
              <ArrowClockwiseIcon aria-hidden="true" size={18} />
              Reintentar
            </button>
          }
        >
          <p>No pudimos cargar los recursos compatibles.</p>
        </CrmAlert>
      ) : loadingResources ? (
        <p role="status" className="text-sm text-muted">
          Cargando recursos compatibles…
        </p>
      ) : applying ? (
        <p role="status" className="text-sm text-muted">
          Cargando políticas…
        </p>
      ) : selectionChanged ? (
        <p role="status" className="text-sm text-muted">
          Seleccioná «Ver políticas» para confirmar la selección.
        </p>
      ) : (
        children
      )}
    </>
  );
}
