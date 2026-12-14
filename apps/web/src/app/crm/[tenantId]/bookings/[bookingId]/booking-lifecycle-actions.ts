"use server";

import {
  cancelBookingRequestSchema,
  correctOutcomeRequestSchema,
  idempotencyKeySchema,
  recordOutcomeRequestSchema,
} from "@agendoxa/shared";
import { revalidatePath } from "next/cache";
import {
  cancelBooking,
  correctBookingOutcome,
  getBookingPermissions,
  recordBookingOutcome,
} from "@/lib/api/bookings";
import {
  lifecycleFailure,
  lifecycleSuccess,
  type LifecycleCommand,
  type LifecycleResult,
} from "../booking-lifecycle.mjs";

const read = (form: FormData, key: string) => {
  const value = form.get(key);
  return typeof value === "string" ? value : "";
};

const invalidReason = (message: string): LifecycleResult => ({
  kind: "error",
  message,
  fieldErrors: { reason: "Ingresá un motivo de entre 1 y 500 caracteres." },
});

// The form's fields as the command's contract, or what to fix first.
function readCommand(command: LifecycleCommand, form: FormData) {
  const reason = read(form, "reason").trim();
  if (command === "record")
    return recordOutcomeRequestSchema.safeParse({
      outcome: read(form, "outcome"),
    });
  if (command === "correct")
    return correctOutcomeRequestSchema.safeParse({
      outcome: read(form, "outcome"),
      reason,
    });
  return cancelBookingRequestSchema.safeParse({
    cause: read(form, "cause"),
    ...(reason ? { reason } : {}),
    ...(read(form, "acceptLate") === "on"
      ? { acceptLateConsequence: true }
      : {}),
    // The slot the person saw: if it moved meanwhile, the API refuses.
    expectedSourceSlot: {
      startAt: read(form, "startAt"),
      resourceId: read(form, "resourceId"),
    },
  });
}

// The form generates the key once per intended change and sends the same one
// on a retry; this action never makes one up, or a retry could repeat it.
export async function runBookingLifecycle(
  tenantId: string,
  bookingId: string,
  userId: string | null,
  command: LifecycleCommand,
  _previous: LifecycleResult | null,
  form: FormData,
): Promise<LifecycleResult> {
  const key = idempotencyKeySchema.safeParse(read(form, "idempotencyKey"));
  if (!key.success)
    return {
      kind: "error",
      message: "El envío no es válido. Recargá la página.",
    };
  // Usability only: the API checks the permission again (API-DM-08).
  const permissions = await getBookingPermissions(tenantId);
  if (!permissions.ok) return lifecycleFailure(permissions.failure, command);
  const { canCancel, canRecordOutcome, canCorrectOutcome } = permissions.value;
  const allowed = {
    cancel: canCancel,
    record: canRecordOutcome,
    correct: canCorrectOutcome,
  }[command];
  if (!allowed) return lifecycleFailure({ kind: "forbidden" }, command);

  const input = readCommand(command, form);
  if (!input.success) {
    if (input.error.issues.some(({ path }) => path[0] === "reason"))
      return invalidReason(
        command === "cancel"
          ? "Contá el motivo del negocio para cancelar."
          : "Contá por qué corregís el resultado.",
      );
    return {
      kind: "error",
      message:
        command === "cancel"
          ? "Elegí quién pide la cancelación."
          : "Elegí si asistió o estuvo ausente.",
    };
  }
  const args = [key.data, userId] as const;
  const result =
    command === "cancel"
      ? await cancelBooking(
          tenantId,
          bookingId,
          cancelBookingRequestSchema.parse(input.data),
          ...args,
        )
      : command === "record"
        ? await recordBookingOutcome(
            tenantId,
            bookingId,
            recordOutcomeRequestSchema.parse(input.data),
            ...args,
          )
        : await correctBookingOutcome(
            tenantId,
            bookingId,
            correctOutcomeRequestSchema.parse(input.data),
            ...args,
          );
  if (!result.ok) return lifecycleFailure(result.failure, command);
  // The change shows in the detail and its history, the agenda, the list,
  // the operation home and the customer's bookings: every CRM page of the
  // business.
  revalidatePath(`/crm/${tenantId}`, "layout");
  return lifecycleSuccess(command, result.value.booking);
}
