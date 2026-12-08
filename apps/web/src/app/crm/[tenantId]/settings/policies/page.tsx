import { Suspense } from "react";
import { notFound } from "next/navigation";
import { SectionHeader } from "@/components/section-header";
import { ApiHttpError } from "@/lib/api/http-client";
import {
  emptyPolicyFields,
  overrideNumbers,
  policyKeys,
  policyScopes,
  tenantNumbers,
  type EffectivePolicy,
} from "@/lib/api/policy-contract.mjs";
import {
  findBookingPolicy,
  getAssignmentMode,
  getBookingPolicies,
  getEffectivePolicy,
  getPolicyPermissions,
  getPolicyResources,
  getPolicyServices,
  policyMockEnabled,
  type PolicyTarget,
} from "@/lib/api/mock-booking-policies";
import { saveAssignmentMode, saveBookingPolicy } from "./policy-actions";
import {
  assignmentLabels,
  describeDeposit,
  describeEffectiveNumber,
  describeRefund,
  policyNumberLabels,
  policyScopeLabels,
} from "./policy-copy";
import { AssignmentForm, PolicyForm } from "./policy-forms";

type Props = PageProps<"/crm/[tenantId]/settings/policies">;

const panel = "space-y-4 rounded-xl border border-border bg-surface p-4 sm:p-6";
const select =
  "min-h-11 w-full min-w-0 rounded-md border border-border bg-background px-2 text-sm";
const button =
  "min-h-11 rounded-md border border-border px-3 text-sm font-medium";
const headings = {
  TENANT: "Política del negocio",
  SERVICE: "Política del servicio",
  RESOURCE: "Política del recurso",
};

export default function PoliciesPage(props: Props) {
  if (!policyMockEnabled()) notFound();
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
  const [policies, services, mode, canEdit] = await Promise.all([
    getBookingPolicies(tenantId),
    getPolicyServices(tenantId),
    getAssignmentMode(tenantId),
    getPolicyPermissions(tenantId),
  ]);
  const activeServices = services.filter((item) => item.isActive);
  const service =
    activeServices.find(({ id }) => id === filters.service) ??
    activeServices[0];
  const resources = service
    ? (await getPolicyResources(tenantId, service.id)).filter(
        (item) => item.isActive,
      )
    : [];
  const resource =
    resources.find(({ id }) => id === filters.resource) ?? resources[0];
  const scope = policyScopes.find((item) => item === filters.scope) ?? "TENANT";
  let target: PolicyTarget | null = null;
  if (scope === "TENANT") target = { scope };
  if (scope === "SERVICE" && service) target = { scope, id: service.id };
  if (scope === "RESOURCE" && resource) target = { scope, id: resource.id };
  const fields =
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
    canEdit,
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
        <button type="submit" className={button}>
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
    mode,
    activeServices,
    resources,
  } = details;
  const keys =
    scope === "TENANT"
      ? [...overrideNumbers, ...tenantNumbers]
      : overrideNumbers;
  return (
    <>
      <form method="get" className="grid items-end gap-3 sm:grid-cols-3">
        <label className="grid min-w-0 gap-1 text-sm">
          Ámbito de edición
          <select name="scope" defaultValue={scope} className={select}>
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
            defaultValue={service?.id}
            className={select}
            disabled={!service}
          >
            {activeServices.map((item) => (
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
            defaultValue={resource?.id}
            className={select}
            disabled={!resource}
          >
            {resources.map((item) => (
              <option key={item.id} value={item.id}>
                {item.name}
              </option>
            ))}
          </select>
        </label>
        <div>
          <button type="submit" className={button}>
            Ver políticas
          </button>
        </div>
      </form>

      <section aria-labelledby="policy-editor" className={panel}>
        <div className="space-y-1">
          <h2 className="text-lg font-semibold" id="policy-editor">
            {headings[scope]}
          </h2>
          {scope === "SERVICE" && service && (
            <p className="text-sm text-muted">{service.name}</p>
          )}
          {scope === "RESOURCE" && resource && (
            <p className="text-sm text-muted">{resource.name}</p>
          )}
          {!canEdit && <p className="text-sm text-muted">Solo lectura</p>}
        </div>
        {!target ? (
          <p className="text-sm">
            Elegí un servicio o recurso para consultar su política.
          </p>
        ) : canEdit ? (
          <>
            <p className="text-sm text-muted">
              {scope === "TENANT"
                ? "Dejá un campo vacío para usar el valor predeterminado."
                : "Dejá un campo vacío para heredarlo."}
            </p>
            <PolicyForm
              key={target.scope === "TENANT" ? "TENANT" : target.id}
              fields={fields}
              keys={keys}
              action={saveBookingPolicy.bind(null, tenantId, target)}
            />
          </>
        ) : (
          <dl className="grid gap-3 text-sm sm:grid-cols-2">
            {keys.map((key) => (
              <div key={key}>
                <dt className="text-muted">{policyNumberLabels[key]}</dt>
                <dd>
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
              mode={mode}
              action={saveAssignmentMode.bind(null, tenantId)}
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
              <p className="rounded-md border border-border p-3 text-sm font-medium">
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
    </>
  );
}

function EffectiveValues({ policy }: { policy: EffectivePolicy }) {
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
