"use server";

import { revalidatePath } from "next/cache";
import {
  idempotencyKeySchema,
  problemSchema,
  uuidSchema,
} from "@agendoxa/shared";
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
  type PolicyMutation,
  type PolicyTarget,
} from "@/lib/api/mock-booking-policies";
import { policyNumberLabels } from "./policy-copy";

export type PolicyResult = {
  kind: "ok" | "error";
  message: string;
  retry?: boolean;
};
export type PolicyAction = (
  previous: PolicyResult | null,
  form: FormData,
) => Promise<PolicyResult>;

function failure(message: string, retry = false): PolicyResult {
  return { kind: "error", message, retry };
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
  userId: string | null,
  form: FormData,
  write: (mutation: PolicyMutation) => Promise<PolicyResult>,
) {
  try {
    const permission = await getPolicyPermissions(tenantId);
    if (!permission.canEdit || permission.userId !== userId)
      return failure("No tenés permiso para editar políticas.");
    const key = idempotencyKeySchema.safeParse(form.get("requestKey"));
    if (!key.success) return failure("Volvé a enviar el cambio.");
    const result = await write({ userId, key: key.data });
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
    if (status === 409 && error instanceof ApiHttpError) {
      const problem = problemSchema.safeParse(error.body);
      const reason = problem.success ? problem.data.reason : undefined;
      if (
        reason === "resource_busy" ||
        reason === "idempotency_request_in_progress"
      )
        return failure(
          "Hay otro cambio en curso. Volvé a intentar en unos segundos.",
          true,
        );
      return failure("Recargá la pantalla y volvé a enviar el cambio.");
    }
    if (status === 400)
      return failure("Revisá los datos ingresados e intentá de nuevo.");
    return failure("No pudimos guardar los cambios. Intentá de nuevo.", true);
  }
}

export async function saveBookingPolicy(
  tenantId: string,
  userId: string | null,
  target: PolicyTarget,
  _state: PolicyResult | null,
  form: FormData,
) {
  return withPolicyPermission(tenantId, userId, form, async (mutation) => {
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
    await putBookingPolicy(
      tenantId,
      target,
      { ...stored, ...changes },
      mutation,
    );
    return { kind: "ok", message: "Política guardada." };
  });
}

export async function saveAssignmentMode(
  tenantId: string,
  userId: string | null,
  _state: PolicyResult | null,
  form: FormData,
) {
  return withPolicyPermission(tenantId, userId, form, async (mutation) => {
    const mode = form.get("mode");
    if (!isAssignmentMode(mode))
      return failure("Elegí un modo de asignación válido.");
    await putAssignmentMode(tenantId, mode, mutation);
    return { kind: "ok", message: "Modo de asignación guardado." };
  });
}
