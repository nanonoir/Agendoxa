import "server-only";

import {
  resourceListSchema,
  tenantContextViewSchema,
  uuidSchema,
} from "@agendoxa/shared";
import { ApiHttpError, requestJson } from "./http-client";
import {
  isDemoQr,
  isWhatsAppConnection,
  isWhatsAppRecord,
} from "./whatsapp-contract.mjs";

export function whatsappMockEnabled() {
  return (
    process.env.NODE_ENV === "development" &&
    process.env.CFG_06_MOCK_WHATSAPP === "1" &&
    process.env.API_BASE_URL === "http://127.0.0.1:3101"
  );
}

async function whatsappRequest(
  tenantId: string,
  path: string,
  options?: RequestInit,
) {
  if (!whatsappMockEnabled()) throw new ApiHttpError(403, undefined);
  if (!uuidSchema.safeParse(tenantId).success)
    throw new ApiHttpError(404, undefined);
  return requestJson(`/api/v1/tenants/${tenantId}${path}`, {
    ...options,
    cache: "no-store",
    signal: AbortSignal.timeout(5000),
  });
}

export async function requireWhatsAppAdmin(tenantId: string) {
  const context = tenantContextViewSchema.parse(
    await whatsappRequest(tenantId, "/me"),
  );
  if (context.tenantId !== tenantId || context.role.systemKey !== "ADMIN") {
    throw new ApiHttpError(403, undefined);
  }
}

function parseAi(data: unknown) {
  if (!isWhatsAppRecord(data) || typeof data.enabled !== "boolean")
    throw new Error("Invalid AI settings");
  return data.enabled;
}

export async function getWhatsAppSettings(tenantId: string) {
  await requireWhatsAppAdmin(tenantId);
  const [connections, catalog, ai] = await Promise.all([
    whatsappRequest(tenantId, "/channel-connections"),
    whatsappRequest(tenantId, "/resources"),
    whatsappRequest(tenantId, "/settings/ai"),
  ]);
  if (
    !isWhatsAppRecord(connections) ||
    !Array.isArray(connections.items) ||
    !connections.items.every(isWhatsAppConnection)
  )
    throw new Error("Invalid WhatsApp connections");
  const resources = resourceListSchema
    .parse(catalog)
    .items.filter(({ isActive }) => isActive)
    .map(({ id, name }) => ({ id, name }));
  const aiEnabled = parseAi(ai);
  return {
    connections: connections.items,
    resources,
    aiEnabled,
    aiActive: aiEnabled,
  };
}

export async function writeWhatsAppSettings(
  tenantId: string,
  path: string,
  method: "POST" | "PATCH" | "PUT",
  body?: object,
) {
  return whatsappRequest(tenantId, path, {
    method,
    ...(body && {
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),
  });
}

export async function getWhatsAppQr(tenantId: string, connectionId: string) {
  const data = await writeWhatsAppSettings(
    tenantId,
    `/channel-connections/${uuidSchema.parse(connectionId)}/qr`,
    "POST",
  );
  if (!isDemoQr(data) || Date.parse(data.expiresAt) <= Date.now())
    throw new Error("Invalid pairing QR");
  return { imageBase64: data.imageBase64, expiresAt: data.expiresAt };
}
