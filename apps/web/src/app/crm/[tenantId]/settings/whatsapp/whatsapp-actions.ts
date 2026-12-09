"use server";

import { problemSchema, uuidSchema } from "@agendoxa/shared";
import { revalidatePath } from "next/cache";
import { ApiHttpError } from "@/lib/api/http-client";
import {
  getWhatsAppQr,
  requireWhatsAppAdmin,
  writeWhatsAppSettings,
} from "@/lib/api/mock-whatsapp-settings";
import {
  isConnectionLabel,
  isConnectionNumber,
  isConnectionScope,
  type DemoQr,
} from "@/lib/api/whatsapp-contract.mjs";

type WhatsAppCommand =
  "create" | "edit" | "pause" | "resume" | "retire" | "ai" | "pair";
export type WhatsAppResult =
  { kind: "ok" | "error"; message: string } | { kind: "qr"; qr: DemoQr };
export type WhatsAppAction = (
  previous: WhatsAppResult | null,
  form: FormData,
) => Promise<WhatsAppResult>;

function failure(message: string): WhatsAppResult {
  return { kind: "error", message };
}

function writeError(error: unknown) {
  if (error instanceof ApiHttpError) {
    const parsed = problemSchema.safeParse(error.body);
    const reason = parsed.success ? parsed.data.reason : undefined;
    if (error.status === 401 || error.status === 403)
      return failure("Solo un Admin puede gestionar estas conexiones.");
    if (error.status === 404)
      return failure("La conexión ya no está disponible.");
    if (reason === "number_in_use")
      return failure(
        "El número ya pertenece a una conexión habilitada o pausada.",
      );
    if (reason === "qr_expired")
      return failure(
        "El QR venció. Solicitá uno nuevo para volver a intentar.",
      );
    if (error.status === 409)
      return failure("El estado de la conexión cambió. Recargá la pantalla.");
    if (error.status === 400)
      return failure("Revisá el número y los recursos seleccionados.");
  }
  return failure("No pudimos completar la operación. Volvé a intentar.");
}

async function runWhatsAppCommand(
  tenantId: string,
  command: WhatsAppCommand,
  id: string,
  form: FormData,
): Promise<WhatsAppResult> {
  if (
    command !== "create" &&
    command !== "ai" &&
    !uuidSchema.safeParse(id).success
  ) {
    return failure("Elegí una conexión válida.");
  }
  const path = `/channel-connections/${id}`;
  switch (command) {
    case "create":
    case "edit": {
      const label = form.get("label");
      const kind = form.get("scope");
      const scope =
        kind === "RESOURCES"
          ? { kind, resourceIds: form.getAll("resourceIds") }
          : { kind };
      if (!isConnectionLabel(label))
        return failure("Ingresá un nombre para la conexión.");
      if (!isConnectionScope(scope))
        return failure(
          "Elegí un alcance y al menos un recurso para una conexión restringida.",
        );
      const configuration = { label: label.trim(), scope };
      if (command === "create") {
        const number = form.get("number");
        if (!isConnectionNumber(number))
          return failure(
            "Ingresá el número internacional con + y código de país, sin espacios.",
          );
        await writeWhatsAppSettings(tenantId, "/channel-connections", "POST", {
          ...configuration,
          number,
        });
        return { kind: "ok", message: "Conexión creada." };
      }
      await writeWhatsAppSettings(tenantId, path, "PATCH", configuration);
      return { kind: "ok", message: "Configuración guardada." };
    }
    case "ai": {
      const enabled = form.get("enabled");
      if (enabled !== "true" && enabled !== "false")
        return failure("Elegí un estado de IA válido.");
      await writeWhatsAppSettings(tenantId, "/settings/ai", "PUT", {
        enabled: enabled === "true",
      });
      return {
        kind: "ok",
        message:
          enabled === "true" ? "IA global encendida." : "IA global apagada.",
      };
    }
    case "pair": {
      const intent = form.get("intent");
      if (intent === "qr")
        return { kind: "qr", qr: await getWhatsAppQr(tenantId, id) };
      if (intent !== "demo-link")
        return failure("Elegí una operación de vinculación.");
      await writeWhatsAppSettings(tenantId, `${path}/demo-link`, "POST");
      return { kind: "ok", message: "Vinculación simulada completada." };
    }
    case "pause":
    case "resume":
    case "retire":
      if (command === "retire" && form.get("confirmed") !== "on")
        return failure("Confirmá el retiro de la conexión.");
      await writeWhatsAppSettings(tenantId, `${path}/${command}`, "POST");
      return {
        kind: "ok",
        message: {
          pause: "Conexión pausada.",
          resume: "Conexión reanudada.",
          retire: "Conexión retirada.",
        }[command],
      };
  }
}

export async function updateWhatsAppSettings(
  tenantId: string,
  command: WhatsAppCommand,
  id: string,
  _previous: WhatsAppResult | null,
  form: FormData,
) {
  try {
    await requireWhatsAppAdmin(tenantId);
    const result = await runWhatsAppCommand(tenantId, command, id, form);
    if (result.kind !== "error")
      revalidatePath(`/crm/${tenantId}/settings/whatsapp`);
    return result;
  } catch (error) {
    return writeError(error);
  }
}
