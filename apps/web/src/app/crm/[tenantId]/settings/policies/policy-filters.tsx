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
  children,
}: {
  scope: PolicyScope;
  serviceId?: string;
  resourceId?: string;
  services: CatalogOption[];
  resources: CatalogOption[];
  children: ReactNode;
}) {
  const pathname = usePathname();
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [selectionChanged, setSelectionChanged] = useState(false);

  function apply(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const submitted = new FormData(event.currentTarget);
    const query = new URLSearchParams();
    for (const key of ["scope", "service", "resource"]) {
      const value = submitted.get(key);
      if (typeof value === "string" && value) query.set(key, value);
    }
    setSelectionChanged(false);
    startTransition(() =>
      router.push(`${pathname}?${query}`, { scroll: false }),
    );
  }

  return (
    <>
      <form method="get" onSubmit={apply}>
        <fieldset
          disabled={pending}
          className="grid items-end gap-3 sm:grid-cols-3"
        >
          <label className="grid min-w-0 gap-1 text-sm">
            Ámbito de edición
            <select
              name="scope"
              defaultValue={scope}
              className={select}
              onChange={() => setSelectionChanged(true)}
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
              defaultValue={serviceId ?? ""}
              className={select}
              disabled={!services.length}
              onChange={(event) => event.currentTarget.form?.requestSubmit()}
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
              defaultValue={resourceId ?? ""}
              className={select}
              disabled={!resources.length}
              onChange={() => setSelectionChanged(true)}
            >
              <option value="">
                {resources.length
                  ? "Elegí un recurso"
                  : "Sin recursos compatibles"}
              </option>
              {resources.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.name}
                </option>
              ))}
            </select>
          </label>
          <div>
            <button
              type="submit"
              className="min-h-11 rounded-md border border-border px-3 text-sm font-medium"
            >
              Ver políticas
            </button>
          </div>
        </fieldset>
      </form>

      {pending ? (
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
