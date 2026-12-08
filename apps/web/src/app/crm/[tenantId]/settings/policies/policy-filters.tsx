"use client";

import { usePathname, useRouter } from "next/navigation";
import { useState, useTransition, type FormEvent, type ReactNode } from "react";
import { policyScopes, type PolicyScope } from "@/lib/api/policy-contract.mjs";
import { policyScopeLabels } from "./policy-copy";

type CatalogOption = { id: string; name: string };

const select =
  "min-h-11 w-full min-w-0 rounded-md border border-border bg-background px-2 text-sm";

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
      <form method="get" onSubmit={apply}>
        <fieldset
          disabled={applying || loadingResources}
          className="grid items-end gap-3 sm:grid-cols-3"
        >
          <label className="grid min-w-0 gap-1 text-sm">
            Ámbito de edición
            <select
              name="scope"
              value={draftScope}
              className={select}
              onChange={(event) => setDraftScope(event.target.value)}
            >
              {policyScopes.map((item) => (
                <option key={item} value={item}>
                  {policyScopeLabels[item]}
                </option>
              ))}
            </select>
          </label>
          <label className="grid min-w-0 gap-1 text-sm">
            Servicio
            <select
              name="service"
              value={draftService}
              className={select}
              disabled={!services.length}
              onChange={(event) => changeService(event.target.value)}
            >
              <option value="" disabled>
                {services.length
                  ? "Elegí un servicio"
                  : "Sin servicios disponibles"}
              </option>
              {services.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.name}
                </option>
              ))}
            </select>
          </label>
          <label className="grid min-w-0 gap-1 text-sm">
            Recurso compatible
            <select
              name="resource"
              value={draftResource}
              className={select}
              disabled={!resourceOptions.length}
              onChange={(event) => setDraftResource(event.target.value)}
            >
              <option value="">
                {loadingResources
                  ? "Cargando recursos…"
                  : resourceOptions.length
                    ? "Elegí un recurso"
                    : "Sin recursos compatibles"}
              </option>
              {resourceOptions.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.name}
                </option>
              ))}
            </select>
          </label>
          <div>
            <button
              type="submit"
              disabled={resourceError}
              className="min-h-11 rounded-md border border-border px-3 text-sm font-medium"
            >
              Ver políticas
            </button>
          </div>
        </fieldset>
      </form>

      {resourceError ? (
        <div className="space-y-2">
          <p role="alert" className="text-sm">
            No pudimos cargar los recursos compatibles.
          </p>
          <button
            type="button"
            onClick={() => changeService(draftService)}
            className="min-h-11 rounded-md border border-border px-3 text-sm font-medium"
          >
            Reintentar
          </button>
        </div>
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
