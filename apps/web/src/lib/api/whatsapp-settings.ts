import "server-only";

import {
  channelConnectionListSchema,
  channelQrChallengeSchema,
  resourceListSchema,
  sessionViewSchema,
  tenantAiSettingsSchema,
  uuidSchema,
  type ChannelConnection,
} from "@agendoxa/shared";
import { headers as incomingHeaders } from "next/headers";
import QRCode from "qrcode";
import { ApiHttpError, requestAuthenticatedJson } from "./http-client";
import * as mock from "./mock-whatsapp-settings";
import {
  getTenantAccess,
  isLegacyUnauthenticatedDemo,
  readSingleSessionCookie,
} from "./session";
import type { DemoQr, WhatsAppConnection } from "./whatsapp-contract.mjs";

// WhatsApp settings against the real Messaging API (functional pilot SPEC-02),
// or the local demo mock when its flags are set. Hiding an action is
// usability only: the API checks the permission again on every command.

export const whatsappMockEnabled = mock.whatsappMockEnabled;

export function whatsappEnabled() {
  return whatsappMockEnabled() || !isLegacyUnauthenticatedDemo();
}

export type WhatsAppAccess = {
  canManage: boolean;
  canManageAi: boolean;
};

/** Without a QR expiry from WhatsApp, the screen still treats it as temporary. */
const DEFAULT_QR_SECONDS = 60;

const options = () =>
  ({ cache: "no-store", signal: AbortSignal.timeout(10_000) }) as const;

function tenantPath(tenantId: string, endpoint: string): `/${string}` {
  if (!uuidSchema.safeParse(tenantId).success)
    throw new ApiHttpError(404, undefined);
  return `/api/v1/tenants/${tenantId}${endpoint}`;
}

async function sessionToken() {
  const { token } = await readSingleSessionCookie();
  if (!token) throw new ApiHttpError(401, undefined);
  return token;
}

/** Reads need `messaging.connections.read`; 403 otherwise. */
export async function getWhatsAppAccess(
  tenantId: string,
): Promise<WhatsAppAccess> {
  if (whatsappMockEnabled()) {
    await mock.requireWhatsAppAdmin(tenantId);
    return { canManage: true, canManageAi: true };
  }
  const access = await getTenantAccess(tenantId);
  if (access.kind === "unavailable") throw new Error("Access unavailable");
  if (access.kind !== "ok") throw new ApiHttpError(403, undefined);
  const granted = new Set(access.context.permissions);
  if (
    access.context.tenantId !== tenantId ||
    !granted.has("messaging.connections.read")
  )
    throw new ApiHttpError(403, undefined);
  return {
    canManage: granted.has("messaging.connections.manage"),
    canManageAi: granted.has("messaging.ai.manage"),
  };
}

const toView = ({
  id,
  label,
  number,
  scope,
  lifecycle,
  status,
  error,
  aiEnabled,
  restrictedUntil,
  bannedUntil,
  requiresRelink,
  restrictionEndedAt,
  hasPendingReplies,
  newContactsCapped,
  warning,
}: ChannelConnection): WhatsAppConnection => ({
  id,
  label,
  number,
  scope,
  lifecycle,
  status,
  error,
  aiEnabled,
  restrictedUntil,
  bannedUntil,
  requiresRelink,
  restrictionEndedAt,
  hasPendingReplies,
  newContactsCapped,
  warning,
});

export async function getWhatsAppSettings(tenantId: string) {
  if (whatsappMockEnabled()) return mock.getWhatsAppSettings(tenantId);
  const token = await sessionToken();
  const read = (endpoint: string) =>
    requestAuthenticatedJson(tenantPath(tenantId, endpoint), token, options());
  const [connections, ai, resources] = await Promise.all([
    read("/channel-connections"),
    read("/settings/ai"),
    // Resource names only label restricted scopes: without catalog access
    // they show as unavailable instead of hiding the connections.
    read("/resources").catch(() => ({ items: [] })),
  ]);
  const { enabled, disabledUntil } = tenantAiSettingsSchema.parse(ai);
  return {
    connections: channelConnectionListSchema
      .parse(connections)
      .items.map(toView),
    aiEnabled: enabled,
    /** The switch can be on while the AI is still paused until an instant. */
    aiActive:
      enabled && (!disabledUntil || Date.parse(disabledUntil) <= Date.now()),
    resources: resourceListSchema
      .parse(resources)
      .items.filter(({ isActive }) => isActive)
      .map(({ id, name }) => ({ id, name })),
  };
}

/**
 * Same-origin write with the session's CSRF token (IAM-03). The request's
 * Origin is forwarded as received; the API compares it with the configured
 * CRM origin.
 */
export async function writeWhatsAppSettings(
  tenantId: string,
  endpoint: string,
  method: "POST" | "PATCH" | "PUT",
  body?: object,
): Promise<unknown> {
  if (whatsappMockEnabled())
    return mock.writeWhatsAppSettings(tenantId, endpoint, method, body);
  const token = await sessionToken();
  const origin = (await incomingHeaders()).get("origin");
  if (!origin) throw new ApiHttpError(403, undefined);
  const session = sessionViewSchema.parse(
    await requestAuthenticatedJson("/api/v1/session", token, options()),
  );
  const headers = new Headers({
    Origin: origin,
    "X-CSRF-Token": session.csrfToken,
  });
  if (body) headers.set("Content-Type", "application/json");
  const data = await requestAuthenticatedJson(
    tenantPath(tenantId, endpoint),
    token,
    {
      ...options(),
      method,
      headers,
      ...(body && { body: JSON.stringify(body) }),
    },
  );
  return data;
}

/**
 * Asks WhatsApp for a fresh pairing QR and renders it on the server. The QR
 * content is never logged nor cached; the image lives only in this response.
 */
export async function getWhatsAppQr(
  tenantId: string,
  connectionId: string,
): Promise<DemoQr> {
  if (whatsappMockEnabled()) return mock.getWhatsAppQr(tenantId, connectionId);
  const challenge = channelQrChallengeSchema.parse(
    await writeWhatsAppSettings(
      tenantId,
      `/channel-connections/${uuidSchema.parse(connectionId)}/qr`,
      "POST",
    ),
  );
  const expiresAt =
    challenge.expiresAt ??
    new Date(
      Date.parse(challenge.observedAt) + DEFAULT_QR_SECONDS * 1000,
    ).toISOString();
  if (Date.parse(expiresAt) <= Date.now())
    throw new ApiHttpError(409, { reason: "qr_expired" });
  const dataUrl = await QRCode.toDataURL(challenge.qrData, {
    errorCorrectionLevel: "M",
    margin: 2,
    width: 264,
  });
  return {
    imageBase64: dataUrl.slice("data:image/png;base64,".length),
    expiresAt,
  };
}
