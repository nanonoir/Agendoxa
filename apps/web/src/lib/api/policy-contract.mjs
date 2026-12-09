import { uuidSchema } from "@agendoxa/shared";

export const overrideNumbers = /** @type {const} */ ([
  "noticeMinutes",
  "reminderLeadMinutes",
  "rescheduleLimit",
]);
export const tenantNumbers = /** @type {const} */ ([
  "bookingLeadMinutes",
  "futureBookingLimit",
]);
export const policyKeys = /** @type {const} */ ([
  ...overrideNumbers,
  ...tenantNumbers,
  "deposit",
  "depositRefundPolicy",
]);
export const policyScopes = /** @type {const} */ ([
  "TENANT",
  "SERVICE",
  "RESOURCE",
]);
export const assignmentModes = /** @type {const} */ ([
  "PREFERENCE_ORDER",
  "ROTATION",
]);
export const maxPolicyNumber = 2_147_483_647;

/** @typedef {typeof policyScopes[number]} PolicyScope */
/** @typedef {typeof assignmentModes[number]} AssignmentMode */
/** @typedef {typeof overrideNumbers[number] | typeof tenantNumbers[number]} NumericPolicyField */
/** @typedef {{mode: "DISABLED", value: null} | {mode: "FIXED" | "PERCENTAGE", value: string}} DepositRule */
/** @typedef {{noticeMinutes: number | null, reminderLeadMinutes: number | null, rescheduleLimit: number | null, deposit: DepositRule | null, depositRefundPolicy: "NO_MONEY_BACK" | "REFUND_POSSIBLE" | null, bookingLeadMinutes?: number | null, futureBookingLimit?: number | null}} PolicyFields */
/** @typedef {{id: string, scope: PolicyScope, serviceId: string | null, resourceId: string | null, fields: PolicyFields}} BookingPolicy */
/** @typedef {PolicyFields & {serviceId: string, resourceId: string, noticeMinutes: number, bookingLeadMinutes: number, deposit: DepositRule, sources: Record<typeof policyKeys[number], PolicyScope | "DEFAULT">}} EffectivePolicy */

/** @param {unknown} data @returns {data is Record<string, unknown>} */
export function isPolicyObject(data) {
  return typeof data === "object" && data !== null && !Array.isArray(data);
}

/** @param {unknown} mode @returns {mode is AssignmentMode} */
export function isAssignmentMode(mode) {
  return assignmentModes.some((item) => item === mode);
}

/** @param {unknown} data @param {number} [minimum] */
export function validPolicyNumber(data, minimum = 0) {
  return (
    data === null ||
    (typeof data === "number" &&
      Number.isInteger(data) &&
      data >= minimum &&
      data <= maxPolicyNumber)
  );
}

/** @param {unknown} data @returns {data is DepositRule} */
function isDeposit(data) {
  if (!isPolicyObject(data) || Object.keys(data).length !== 2) return false;
  if (data.mode === "DISABLED") return data.value === null;
  if (typeof data.value !== "string") return false;
  if (data.mode === "FIXED")
    return /^(0\.(0[1-9]|[1-9][0-9])|[1-9][0-9]{0,9}\.[0-9]{2})$/.test(
      data.value,
    );
  return (
    data.mode === "PERCENTAGE" &&
    /^(100\.00|0\.(0[1-9]|[1-9][0-9])|[1-9][0-9]?\.[0-9]{2})$/.test(data.value)
  );
}

/** @param {unknown} value @param {boolean} tenant @returns {value is PolicyFields} */
export function isPolicyFields(value, tenant) {
  if (!isPolicyObject(value)) return false;
  const size = tenant
    ? policyKeys.length
    : policyKeys.length - tenantNumbers.length;
  return (
    Object.keys(value).length === size &&
    overrideNumbers.every((key) => validPolicyNumber(value[key])) &&
    (value.deposit === null || isDeposit(value.deposit)) &&
    (value.depositRefundPolicy === null ||
      value.depositRefundPolicy === "NO_MONEY_BACK" ||
      value.depositRefundPolicy === "REFUND_POSSIBLE") &&
    (tenant
      ? validPolicyNumber(value.bookingLeadMinutes) &&
        validPolicyNumber(value.futureBookingLimit, 1)
      : tenantNumbers.every((key) => !(key in value)))
  );
}

/** @param {unknown} data @returns {data is BookingPolicy} */
export function isBookingPolicy(data) {
  if (!isPolicyObject(data) || !uuidSchema.safeParse(data.id).success)
    return false;
  if (data.scope === "TENANT")
    return (
      data.serviceId === null &&
      data.resourceId === null &&
      isPolicyFields(data.fields, true)
    );
  if (data.scope === "SERVICE")
    return (
      uuidSchema.safeParse(data.serviceId).success &&
      data.resourceId === null &&
      isPolicyFields(data.fields, false)
    );
  return (
    data.scope === "RESOURCE" &&
    data.serviceId === null &&
    uuidSchema.safeParse(data.resourceId).success &&
    isPolicyFields(data.fields, false)
  );
}

/** @param {unknown} data @returns {data is EffectivePolicy} */
export function isEffectivePolicy(data) {
  if (
    !isPolicyObject(data) ||
    !isPolicyObject(data.sources) ||
    !uuidSchema.safeParse(data.serviceId).success ||
    !uuidSchema.safeParse(data.resourceId).success
  )
    return false;
  const { sources } = data;
  const fields = Object.fromEntries(policyKeys.map((key) => [key, data[key]]));
  return (
    isPolicyFields(fields, true) &&
    fields.noticeMinutes !== null &&
    fields.bookingLeadMinutes !== null &&
    fields.deposit !== null &&
    policyKeys.every(
      (key) =>
        sources[key] === "DEFAULT" ||
        policyScopes.some((scope) => scope === sources[key]),
    )
  );
}

/** @param {boolean} tenant @returns {PolicyFields} */
export function emptyPolicyFields(tenant) {
  const fields = {
    noticeMinutes: null,
    reminderLeadMinutes: null,
    rescheduleLimit: null,
    deposit: null,
    depositRefundPolicy: null,
  };
  return tenant
    ? { ...fields, bookingLeadMinutes: null, futureBookingLimit: null }
    : fields;
}
