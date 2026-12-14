import { Suspense } from "react";
import type { EffectiveBookingPolicy } from "@agendoxa/shared";
import { notFound } from "next/navigation";
import { ArrowClockwiseIcon } from "@phosphor-icons/react/dist/ssr/ArrowClockwise";
import { SectionHeader } from "@/components/section-header";
import { ApiHttpError } from "@/lib/api/http-client";
import {
  emptyPolicyFields,
  overrideNumbers,
  policyKeys,
  policyScopes,
  tenantNumbers,
  type PolicyFields,
} from "@/lib/api/policy-contract.mjs";
import {
  findBookingPolicy,
  getAssignmentMode,
  getBookingPolicies,
  getEffectivePolicy,
  getPolicyPermissions,
  getPolicyResourceOptions,
  getPolicyServices,
  policiesEnabled,
  type PolicyTarget,
} from "@/lib/api/mock-booking-policies";
import {
  loadPolicyResourceOptions,
  saveAssignmentMode,
  saveBookingPolicy,
} from "./policy-actions";
import {
  assignmentLabels,
  describeDeposit,
  describeEffectiveNumber,
  describeRefund,
  policyNumberLabels,
  policyScopeLabels,
} from "./policy-copy";
import { AssignmentForm, PolicyForm } from "./policy-forms";
import { PolicyFilters } from "./policy-filters";

type Props = PageProps<"/crm/[tenantId]/settings/policies">;

const panel = "crm-panel min-w-0 space-y-4";
const headings = {
  TENANT: "Política del negocio",
  SERVICE: "Política del servicio",
  RESOURCE: "Política del recurso",
};

export default function PoliciesPage(props: Props) {
  if (!policiesEnabled()) notFound();
  return (
    <>
      <SectionHeader title="Políticas de reserva y asignación" />
      <Suspense
        fallback={
          <p role="status" className="text-muted">
            Cargando políticas…
          </p>
        }
      >
        <PolicyDetails {...props} />
      </Suspense>
    </>
  );
}

async function loadPolicies(
  tenantId: string,
  filters: Awaited<Props["searchParams"]>,
) {
  const [policies, services, mode, permission] = await Promise.all([
    getBookingPolicies(tenantId),
    getPolicyServices(tenantId),
    getAssignmentMode(tenantId),
    getPolicyPermissions(tenantId),
  ]);
  const activeServices = services.filter((item) => item.isActive);
  const service =
    filters.service === undefined
      ? activeServices[0]
      : activeServices.find(({ id }) => id === filters.service);
  const resources = service
    ? await getPolicyResourceOptions(tenantId, service.id)
    : [];
  const resource = resources.find(({ id }) => id === filters.resource);
  const scope = policyScopes.find((item) => item === filters.scope) ?? "TENANT";
  let target: PolicyTarget | null = null;
  if (scope === "TENANT") target = { scope };
  if (scope === "SERVICE" && service) target = { scope, id: service.id };
  if (scope === "RESOURCE" && resource) target = { scope, id: resource.id };
  const fields: PolicyFields =
    (target && findBookingPolicy(policies, target)?.fields) ??
    emptyPolicyFields(scope === "TENANT");
  const effective =
    service && resource
      ? await getEffectivePolicy(tenantId, service.id, resource.id)
      : null;
  return {
    service,
    resource,
    scope,
    target,
    fields,
    effective,
    ...permission,
    mode,
    activeServices,
    resources,
  };
}

async function PolicyDetails({ params, searchParams }: Props) {
  const [{ tenantId }, filters] = await Promise.all([params, searchParams]);
  let details;
  try {
    details = await loadPolicies(tenantId, filters);
  } catch (error) {
    const status = error instanceof ApiHttpError ? error.status : undefined;
    if (status === 404)
      return <p role="alert">No encontramos las políticas de este negocio.</p>;
    if (status === 401 || status === 403)
      return <p role="alert">No tenés permiso para ver las políticas.</p>;
    return (
      <form method="get" className="space-y-3">
        <p role="alert">No pudimos cargar las políticas de reserva.</p>
        <button type="submit" className="crm-button">
          <ArrowClockwiseIcon aria-hidden="true" size={18} />
          Reintentar
        </button>
      </form>
    );
  }

  const {
    service,
    resource,
    scope,
    target,
    fields,
    effective,
    canEdit,
    userId,
    mode,
    activeServices,
    resources,
  } = details;
  const keys =
    scope === "TENANT"
      ? [...overrideNumbers, ...tenantNumbers]
      : overrideNumbers;
  return (
    <PolicyFilters
      key={JSON.stringify([filters.scope, filters.service, filters.resource])}
      scope={scope}
      serviceId={service?.id}
      resourceId={resource?.id}
      services={activeServices.map(({ id, name }) => ({ id, name }))}
      resources={resources}
      loadResourcesAction={loadPolicyResourceOptions.bind(null, tenantId)}
    >
      <section aria-labelledby="policy-editor" className={panel}>
        <div className="space-y-1">
          <h2 className="text-lg font-semibold" id="policy-editor">
            {headings[scope]}
          </h2>
          <p className="wrap-anywhere text-sm text-muted">
            Ámbito: {policyScopeLabels[scope]}
            {scope === "SERVICE" && service && ` · ${service.name}`}
            {scope === "RESOURCE" && resource && ` · ${resource.name}`}
          </p>
          {!canEdit && <p className="text-sm text-muted">Solo lectura</p>}
        </div>
        {!target ? (
          <p className="text-sm">
            {scope === "RESOURCE"
              ? "Elegí un recurso compatible para editar su política."
              : "Elegí un servicio disponible para consultar su política."}
          </p>
        ) : canEdit ? (
          <>
            <p className="text-sm text-muted">
              {scope === "TENANT"
                ? "Dejá un campo vacío para usar el valor predeterminado."
                : "Dejá un campo vacío para heredarlo."}
            </p>
            <PolicyForm
              key={JSON.stringify([userId, target])}
              fields={fields}
              keys={keys}
              emptyLabel={scope === "TENANT" ? "Predeterminado" : "Heredado"}
              action={saveBookingPolicy.bind(null, tenantId, userId, target)}
            />
          </>
        ) : (
          <dl className="grid gap-3 text-sm sm:grid-cols-2">
            {keys.map((key) => (
              <div key={key} className="border-b border-border pb-2">
                <dt className="text-muted">{policyNumberLabels[key]}</dt>
                <dd className="font-medium">
                  {fields[key] ??
                    (scope === "TENANT" ? "Predeterminado" : "Heredado")}
                </dd>
              </div>
            ))}
          </dl>
        )}
        {target && (
          <p className="text-sm">
            <strong>Seña configurada</strong> ·{" "}
            {fields.deposit
              ? describeDeposit(fields.deposit)
              : scope === "TENANT"
                ? "Predeterminada"
                : "Heredada"}
          </p>
        )}
      </section>

      {scope === "TENANT" && (
        <section aria-labelledby="assignment" className={panel}>
          <h2 className="text-lg font-semibold" id="assignment">
            Asignación de recursos
          </h2>
          <p className="text-sm text-muted">
            Se aplica cuando el cliente elige cualquier recurso compatible.
          </p>
          {canEdit ? (
            <AssignmentForm
              key={userId ?? "mock"}
              mode={mode}
              action={saveAssignmentMode.bind(null, tenantId, userId)}
            />
          ) : (
            <p>{assignmentLabels[mode]}</p>
          )}
        </section>
      )}

      <section aria-labelledby="effective-policy" className={panel}>
        <div className="space-y-1">
          <h2 className="text-lg font-semibold" id="effective-policy">
            Política efectiva
          </h2>
          <p className="text-sm text-muted">
            Cada campo se resuelve en este orden: recurso, servicio, negocio y
            valor predeterminado.
          </p>
        </div>
        {effective && service && resource ? (
          <>
            <p className="text-sm font-medium">
              {service.name} · {resource.name}
            </p>
            <EffectiveValues policy={effective} />
            {effective.deposit.mode !== "DISABLED" && (
              <p className="rounded-xl border border-border p-3 text-sm font-medium">
                Esta política exige seña. Una reserva sin seña queda bloqueada.
              </p>
            )}
            <p className="text-sm text-muted">
              La seña y su devolución se muestran en solo lectura. El cobro
              queda fuera de este incremento.
            </p>
          </>
        ) : (
          <p className="text-sm">
            Elegí un servicio y un recurso compatible para ver los valores
            efectivos.
          </p>
        )}
      </section>
    </PolicyFilters>
  );
}

function EffectiveValues({ policy }: { policy: EffectiveBookingPolicy }) {
  return (
    <table
      aria-label="Valores efectivos"
      className="w-full border-collapse text-left text-sm"
    >
      <thead>
        <tr className="border-b border-border">
          <th scope="col" className="py-2 pr-2 font-medium">
            Campo
          </th>
          <th scope="col" className="py-2 pr-2 font-medium">
            Valor
          </th>
          <th scope="col" className="py-2 font-medium">
            Origen
          </th>
        </tr>
      </thead>
      <tbody>
        {policyKeys.map((key) => {
          const label =
            key === "deposit"
              ? "Seña"
              : key === "depositRefundPolicy"
                ? "Devolución de seña"
                : policyNumberLabels[key];
          const value =
            key === "deposit"
              ? describeDeposit(policy.deposit)
              : key === "depositRefundPolicy"
                ? describeRefund(policy.depositRefundPolicy)
                : describeEffectiveNumber(key, policy[key]);
          const origin = policy.sources[key];
          return (
            <tr key={key} className="border-b border-border align-top">
              <th scope="row" className="py-2 pr-2 font-normal">
                {label}
              </th>
              <td className="wrap-anywhere py-2 pr-2">{value}</td>
              <td className="wrap-anywhere py-2">
                {origin === "DEFAULT"
                  ? "Por defecto"
                  : policyScopeLabels[origin]}
              </td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}
