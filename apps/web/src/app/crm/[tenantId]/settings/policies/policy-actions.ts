"use server";

import { revalidatePath } from "next/cache";
import { uuidSchema } from "@agendoxa/shared";
import {
  emptyPolicyFields,
  isAssignmentMode,
  overrideNumbers,
  tenantNumbers,
  validPolicyNumber,
  type NumericPolicyField,
} from "@/lib/api/policy-contract.mjs";
import { ApiHttpError } from "@/lib/api/http-client";
import {
  findBookingPolicy,
  getBookingPolicies,
  getPolicyPermissions,
  getPolicyResourceOptions,
  putAssignmentMode,
  putBookingPolicy,
  type PolicyTarget,
} from "@/lib/api/mock-booking-policies";
import { policyNumberLabels } from "./policy-copy";

export type PolicyResult = { kind: "ok" | "error"; message: string };
export type PolicyAction = (
  previous: PolicyResult | null,
  form: FormData,
) => Promise<PolicyResult>;

function failure(message: string): PolicyResult {
  return { kind: "error", message };
}

export async function loadPolicyResourceOptions(
  tenantId: string,
  serviceId: string,
) {
  try {
    await getPolicyPermissions(tenantId);
    return await getPolicyResourceOptions(tenantId, serviceId);
  } catch {
    return null;
  }
}

async function withPolicyPermission(
  tenantId: string,
  write: () => Promise<PolicyResult>,
) {
  try {
    if (!(await getPolicyPermissions(tenantId)))
      return failure("No tenés permiso para editar políticas.");
    const result = await write();
    if (result.kind === "ok")
      revalidatePath(`/crm/${tenantId}/settings/policies`);
    return result;
  } catch (error) {
    const status = error instanceof ApiHttpError ? error.status : undefined;
    if (status === 401 || status === 403)
      return failure("No tenés permiso para editar políticas.");
    if (status === 404)
      return failure(
        "La política o el elemento del catálogo ya no está disponible.",
      );
    if (status === 409)
      return failure(
        "La política cambió. Recargá la pantalla y volvé a intentar.",
      );
    if (status === 400)
      return failure("Revisá los datos ingresados e intentá de nuevo.");
    return failure("No pudimos guardar los cambios. Intentá de nuevo.");
  }
}

export async function saveBookingPolicy(
  tenantId: string,
  target: PolicyTarget,
  _state: PolicyResult | null,
  form: FormData,
) {
  return withPolicyPermission(tenantId, async () => {
    const tenant = target.scope === "TENANT";
    if (!tenant && !uuidSchema.safeParse(target.id).success)
      return failure("Elegí un servicio o recurso válido.");
    const keys = tenant
      ? [...overrideNumbers, ...tenantNumbers]
      : overrideNumbers;
    const changes: Partial<Record<NumericPolicyField, number | null>> = {};
    for (const key of keys) {
      const raw = form.get(key);
      const minimum = key === "futureBookingLimit" ? 1 : 0;
      const value =
        raw === ""
          ? null
          : typeof raw === "string" && /^\d+$/.test(raw)
            ? Number(raw)
            : NaN;
      if (!validPolicyNumber(value, minimum)) {
        return failure(
          `${policyNumberLabels[key]} debe ser un entero de al menos ${minimum} o quedar vacío.`,
        );
      }
      changes[key] = value;
    }
    const policies = await getBookingPolicies(tenantId);
    const stored =
      findBookingPolicy(policies, target)?.fields ?? emptyPolicyFields(tenant);
    // These replacement endpoints require the full policy, including read-only fields.
    await putBookingPolicy(tenantId, target, { ...stored, ...changes });
    return { kind: "ok", message: "Política guardada." };
  });
}

export async function saveAssignmentMode(
  tenantId: string,
  _state: PolicyResult | null,
  form: FormData,
) {
  return withPolicyPermission(tenantId, async () => {
    const mode = form.get("mode");
    if (!isAssignmentMode(mode))
      return failure("Elegí un modo de asignación válido.");
    await putAssignmentMode(tenantId, mode);
    return { kind: "ok", message: "Modo de asignación guardado." };
  });
}
