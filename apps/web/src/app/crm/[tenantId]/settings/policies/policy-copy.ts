import type {
  AssignmentMode,
  DepositRule,
  EffectivePolicy,
  NumericPolicyField,
  PolicyScope,
} from "@/lib/api/policy-contract.mjs";

export const policyScopeLabels: Record<PolicyScope, string> = {
  TENANT: "Negocio",
  SERVICE: "Servicio",
  RESOURCE: "Recurso",
};
export const assignmentLabels: Record<AssignmentMode, string> = {
  PREFERENCE_ORDER: "Orden de preferencia",
  ROTATION: "Rotación",
};
export const policyNumberLabels: Record<NumericPolicyField, string> = {
  noticeMinutes: "Aviso previo para cambios (minutos)",
  reminderLeadMinutes: "Anticipación del recordatorio (minutos)",
  rescheduleLimit: "Límite de reprogramaciones",
  bookingLeadMinutes: "Anticipación mínima de reserva (minutos)",
  futureBookingLimit: "Tope de reservas futuras",
};

export function describeDeposit(deposit: DepositRule) {
  if (deposit.mode === "DISABLED") return "Sin seña";
  if (deposit.mode === "PERCENTAGE")
    return `Seña requerida · ${deposit.value} %`;
  return `Seña requerida · ${deposit.value} en la moneda del negocio`;
}

export function describeRefund(policy: EffectivePolicy["depositRefundPolicy"]) {
  if (policy === "NO_MONEY_BACK") return "Sin devolución";
  if (policy === "REFUND_POSSIBLE") return "Devolución posible";
  return "Sin configurar";
}

export function describeEffectiveNumber(
  key: NumericPolicyField,
  value: number | null | undefined,
) {
  if (value != null) return String(value);
  if (key === "futureBookingLimit") return "Desactivado";
  if (key === "rescheduleLimit") return "Sin límite";
  return "Sin configurar";
}
