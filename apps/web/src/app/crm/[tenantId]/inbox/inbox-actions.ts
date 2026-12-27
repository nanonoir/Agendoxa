"use server";

import {
  handoffPresetMinutesSchema,
  problemSchema,
  sendManualMessageRequestSchema,
} from "@agendoxa/shared";
import { revalidatePath } from "next/cache";
import { ApiHttpError } from "@/lib/api/http-client";
import { changeControl, getInboxAccess, sendMessage } from "@/lib/api/inbox";
import { deliveryState, isUncertain } from "./inbox-copy";

export type InboxResult = {
  kind: "ok" | "error";
  message: string;
  /** The outcome is unknown: send the same request again, same key. */
  retrySameRequest?: boolean;
  /** Recorded in the history and not to be written again. */
  clearDraft?: boolean;
};

export type InboxAction = (form: FormData) => Promise<InboxResult>;

const failure = (message: string, retrySameRequest = false): InboxResult => ({
  kind: "error",
  message,
  retrySameRequest,
});

const connectionMessages: Record<string, string> = {
  connection_paused: "La conexión está pausada: no se envió.",
  connection_retired: "La conexión fue retirada: no se envió.",
  connection_not_ready: "WhatsApp no está conectado: no se envió.",
  connection_restricted:
    "No se envió: WhatsApp restringió temporalmente este número.",
  new_contacts_capped:
    "WhatsApp limitó los contactos nuevos de este número: no se envió.",
  provider_unavailable: "WhatsApp (WAHA) no está disponible: no se envió.",
};

function writeError(error: unknown): InboxResult {
  if (error instanceof ApiHttpError) {
    const parsed = problemSchema.safeParse(error.body);
    const reason = parsed.success ? parsed.data.reason : undefined;
    if (reason && reason in connectionMessages)
      return failure(connectionMessages[reason]!);
    if (error.status === 401 || error.status === 403)
      return failure("Tu rol no permite esta acción en la conversación.");
    if (error.status === 404)
      return failure("La conversación ya no está disponible.");
    if (error.status < 500)
      return failure("La conversación cambió. Actualizá la pantalla.");
  }
  return failure(
    "No pudimos confirmar el resultado. Reintentá sin cambiar el texto: no se duplica.",
    true,
  );
}

export async function sendReply(
  tenantId: string,
  conversationId: string,
  form: FormData,
): Promise<InboxResult> {
  const input = sendManualMessageRequestSchema.safeParse({
    text: form.get("text"),
  });
  if (!input.success)
    return failure("Escribí un mensaje de hasta 4096 letras.");
  const key = form.get("idempotencyKey");
  if (typeof key !== "string") return failure("Actualizá la pantalla.");
  try {
    if (!(await getInboxAccess(tenantId)).canReply)
      return failure("Tu rol no permite responder conversaciones.");
    const { dispatch } = await sendMessage(
      tenantId,
      conversationId,
      input.data.text,
      key,
    );
    revalidatePath(`/crm/${tenantId}/inbox`);
    const state = deliveryState(dispatch);
    return state.tone === "problem"
      ? { ...failure(state.label), clearDraft: isUncertain(dispatch) }
      : { kind: "ok", message: `Mensaje: ${state.label}`, clearDraft: true };
  } catch (error) {
    revalidatePath(`/crm/${tenantId}/inbox`);
    return writeError(error);
  }
}

export type ControlCommand = "takeover" | "handback" | "review";

export async function changeConversationControl(
  tenantId: string,
  conversationId: string,
  command: ControlCommand,
  form: FormData,
): Promise<InboxResult> {
  try {
    if (!(await getInboxAccess(tenantId)).canHandoff)
      return failure("Tu rol no permite cambiar quién atiende.");
    if (command === "takeover") {
      const minutes = handoffPresetMinutesSchema.safeParse(
        Number(form.get("minutes")),
      );
      await changeControl(
        tenantId,
        conversationId,
        "takeover",
        minutes.success
          ? { mode: "TIMED", durationMinutes: minutes.data }
          : { mode: "INDEFINITE" },
      );
    } else if (command === "handback") {
      await changeControl(tenantId, conversationId, "handback", {});
    } else {
      await changeControl(tenantId, conversationId, "ambiguity/clear", {});
    }
    revalidatePath(`/crm/${tenantId}/inbox`);
    return {
      kind: "ok",
      message: {
        takeover: "Tomaste la conversación.",
        handback: "Conversación devuelta a Doxa.",
        review: "Revisión registrada.",
      }[command],
    };
  } catch (error) {
    return writeError(error);
  }
}
