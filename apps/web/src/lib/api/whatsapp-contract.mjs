import { instantSchema, uuidSchema } from "@agendoxa/shared";

/** @typedef {{kind: "GENERAL"} | {kind: "RESOURCES", resourceIds: string[]}} ConnectionScope */
/** @typedef {{id: string, label: string, number: string, scope: ConnectionScope, lifecycle: "ACTIVE" | "PAUSED" | "RETIRED", status: "CONNECTED" | "AWAITING_QR" | "DISCONNECTED" | "FAILED", error: "PROVIDER_UNAVAILABLE" | null}} WhatsAppConnection */
/** @typedef {{imageBase64: string, expiresAt: string}} DemoQr */

export const connectionLabelLimit = 80;
export const whatsappDemoTenants = {
  admin: "00000000-0000-4000-8000-000000001080",
  staff: "00000000-0000-4000-8000-000000001081",
  otherAdmin: "00000000-0000-4000-8000-000000001087",
};

/** @param {unknown} data @returns {data is Record<string, unknown>} */
export function isWhatsAppRecord(data) {
  return data !== null && typeof data === "object" && !Array.isArray(data);
}

/** @param {unknown} value @returns {value is string} */
export function isConnectionLabel(value) {
  return (
    typeof value === "string" &&
    value.trim().length > 0 &&
    value.trim().length <= connectionLabelLimit
  );
}

/** @param {unknown} value @returns {value is string} */
export function isConnectionNumber(value) {
  return typeof value === "string" && /^\+[1-9][0-9]{1,14}$/.test(value);
}

/** @param {unknown} value @returns {value is ConnectionScope} */
export function isConnectionScope(value) {
  if (!isWhatsAppRecord(value)) return false;
  if (value.kind === "GENERAL") return Object.keys(value).length === 1;
  return (
    value.kind === "RESOURCES" &&
    Object.keys(value).length === 2 &&
    Array.isArray(value.resourceIds) &&
    value.resourceIds.length > 0 &&
    value.resourceIds.every((id) => uuidSchema.safeParse(id).success) &&
    new Set(value.resourceIds).size === value.resourceIds.length
  );
}

/** @param {unknown} value @returns {value is WhatsAppConnection} */
export function isWhatsAppConnection(value) {
  return (
    isWhatsAppRecord(value) &&
    Object.keys(value).length === 7 &&
    uuidSchema.safeParse(value.id).success &&
    isConnectionLabel(value.label) &&
    isConnectionNumber(value.number) &&
    isConnectionScope(value.scope) &&
    (value.lifecycle === "ACTIVE" ||
      value.lifecycle === "PAUSED" ||
      value.lifecycle === "RETIRED") &&
    (value.status === "CONNECTED" ||
      value.status === "AWAITING_QR" ||
      value.status === "DISCONNECTED" ||
      value.status === "FAILED") &&
    (value.error === null || value.error === "PROVIDER_UNAVAILABLE")
  );
}

/** @param {unknown} value @returns {value is DemoQr} */
export function isDemoQr(value) {
  return (
    isWhatsAppRecord(value) &&
    Object.keys(value).length === 2 &&
    typeof value.imageBase64 === "string" &&
    value.imageBase64.length <= 4096 &&
    /^iVBORw0KGgo[A-Za-z0-9+/]+=*$/.test(value.imageBase64) &&
    typeof value.expiresAt === "string" &&
    instantSchema.safeParse(value.expiresAt).success
  );
}
