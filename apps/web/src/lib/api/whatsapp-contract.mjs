import { instantSchema, uuidSchema } from "@agendoxa/shared";

/** @typedef {{kind: "GENERAL"} | {kind: "RESOURCES", resourceIds: string[]}} ConnectionScope */
/** @typedef {{id: string, label: string, number: string, scope: ConnectionScope, lifecycle: "ACTIVE" | "PAUSED" | "RETIRED", status: "CONNECTED" | "AWAITING_QR" | "DISCONNECTED" | "FAILED", error: "PROVIDER_UNAVAILABLE" | "PROVIDER_RESTRICTED" | null, aiEnabled?: boolean, restrictedUntil?: string | null, bannedUntil?: string | null, requiresRelink?: boolean, restrictionEndedAt?: string | null, hasPendingReplies?: boolean, newContactsCapped?: boolean, warning?: "FIRST" | "SECOND" | null}} WhatsAppConnection */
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

/** @param {unknown} value */
function isOptionalInstant(value) {
  return value == null || instantSchema.safeParse(value).success;
}

/** @param {unknown} value */
function isOptionalBoolean(value) {
  return value === undefined || typeof value === "boolean";
}

/**
 * Tolerant reader: the restriction fields are optional and unknown keys are
 * ignored, so payloads from before and after delivery A both parse.
 * @param {unknown} value @returns {value is WhatsAppConnection}
 */
export function isWhatsAppConnection(value) {
  return (
    isWhatsAppRecord(value) &&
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
    (value.error === null ||
      value.error === "PROVIDER_UNAVAILABLE" ||
      value.error === "PROVIDER_RESTRICTED") &&
    isOptionalBoolean(value.aiEnabled) &&
    isOptionalInstant(value.restrictedUntil) &&
    isOptionalInstant(value.bannedUntil) &&
    isOptionalBoolean(value.requiresRelink) &&
    isOptionalInstant(value.restrictionEndedAt) &&
    isOptionalBoolean(value.hasPendingReplies) &&
    isOptionalBoolean(value.newContactsCapped) &&
    (value.warning == null ||
      value.warning === "FIRST" ||
      value.warning === "SECOND")
  );
}

/** How long the recovery notice stays on screen. */
const recoveryNoticeMs = 24 * 60 * 60 * 1000;

/**
 * Recovery notice of a number: shown only while automatic replies really work.
 * An older payload without the connection's AI state is not proof of that.
 * `draining` is false while the provider holds new contacts: their messages
 * stay pending.
 * @param {WhatsAppConnection} connection
 * @param {boolean} tenantAiActive
 * @returns {{visible: boolean, draining: boolean}}
 */
export function recoveryNotice(connection, tenantAiActive, now = Date.now()) {
  const { restrictionEndedAt } = connection;
  const visible =
    connection.lifecycle === "ACTIVE" &&
    connection.status === "CONNECTED" &&
    connection.error !== "PROVIDER_RESTRICTED" &&
    connection.aiEnabled === true &&
    tenantAiActive &&
    !!restrictionEndedAt &&
    now - Date.parse(restrictionEndedAt) < recoveryNoticeMs;
  // Only announced when messages really are pending.
  return {
    visible,
    draining:
      visible &&
      !connection.newContactsCapped &&
      connection.hasPendingReplies === true,
  };
}

/**
 * A temporary ban whose reported end has not passed: the number cannot be
 * reconnected yet.
 * @param {Pick<WhatsAppConnection, "error" | "bannedUntil">} connection
 */
export function reconnectBlocked({ error, bannedUntil }, now = Date.now()) {
  return (
    error === "PROVIDER_RESTRICTED" &&
    !!bannedUntil &&
    Date.parse(bannedUntil) > now
  );
}

/**
 * Any number that is not connected can ask for a QR, restricted or not: after a
 * lost logout notice that request is the only way back. It never lifts the
 * restriction by itself. A temporary ban hides it until the reported end.
 * @param {Pick<WhatsAppConnection, "lifecycle" | "status" | "requiresRelink" | "error" | "bannedUntil">} connection
 */
export function canRequestPairing(connection, now = Date.now()) {
  const { lifecycle, status, requiresRelink } = connection;
  return (
    lifecycle === "ACTIVE" &&
    (status !== "CONNECTED" || requiresRelink === true) &&
    !reconnectBlocked(connection, now)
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
