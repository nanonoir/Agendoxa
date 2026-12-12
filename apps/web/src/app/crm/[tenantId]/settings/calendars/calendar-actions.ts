"use server";

import {
  idempotencyKeySchema,
  problemSchema,
  uuidSchema,
} from "@agendoxa/shared";
import { revalidatePath } from "next/cache";
import {
  isExceptionInput,
  weeklyRulesError,
} from "@/lib/api/calendar-contract.mjs";
import { ApiHttpError } from "@/lib/api/http-client";
import {
  changeCalendar,
  getCalendarPermissions,
  getCalendarTimezone,
} from "@/lib/api/mock-calendars";
import { toCalendarInstant } from "./calendar-dates";

export type CalendarResult = {
  kind: "success" | "error";
  message: string;
  retry?: boolean;
};
export type CalendarAction = (
  state: CalendarResult | null,
  values: FormData,
) => Promise<CalendarResult>;
type CalendarCommand =
  | "rules"
  | "createCalendar"
  | "deleteCalendar"
  | "createException"
  | "deleteException";

function error(message: string, retry = false): CalendarResult {
  return { kind: "error", message, retry };
}

function mutationError(cause: unknown) {
  if (cause instanceof ApiHttpError) {
    const problem = problemSchema.safeParse(cause.body);
    const reason = problem.success ? problem.data.reason : undefined;
    if (cause.status === 403 || cause.status === 401)
      return error("No tenés permiso para editar horarios.");
    if (cause.status === 404)
      return error(
        "El calendario, el recurso o la excepción ya no está disponible.",
      );
    if (cause.status === 400)
      return error("Revisá los horarios ingresados y volvé a intentar.");
    if (reason === "calendar_has_exceptions")
      return error(
        "Quitá los bloqueos y las aperturas del recurso antes de volver al horario base.",
      );
    if (reason === "opening_in_use")
      return error("Esta apertura tiene una reserva y no se puede quitar.");
    if (
      reason === "idempotency_request_in_progress" ||
      reason === "resource_busy"
    ) {
      return error(
        "Hay otro cambio en curso. Volvé a intentar en unos segundos.",
        true,
      );
    }
    if (cause.status === 409)
      return error(
        "El calendario cambió. Actualizá la página y volvé a intentar.",
      );
  }
  return error("No pudimos guardar el cambio. Volvé a intentar.", true);
}

async function runChange(
  tenantId: string,
  userId: string | null,
  command: CalendarCommand,
  id: string,
  key: string,
  values: FormData,
): Promise<CalendarResult> {
  switch (command) {
    case "rules": {
      const days = values.getAll("weekday");
      const starts = values.getAll("startTime");
      const ends = values.getAll("endTime");
      if (starts.length !== days.length || ends.length !== days.length)
        return error("Completá todas las franjas.");
      const rules = days.map((weekday, index) => ({
        weekday,
        startTime: starts[index],
        endTime: ends[index],
      }));
      const validation = weeklyRulesError(rules);
      if (validation) return error(validation);
      await changeCalendar(
        tenantId,
        `/calendars/${id}/rules`,
        "PUT",
        userId,
        key,
        {
          rules,
        },
      );
      return { kind: "success", message: "Horarios guardados." };
    }
    case "createCalendar":
      await changeCalendar(
        tenantId,
        `/resources/${id}/calendar`,
        "PUT",
        userId,
        key,
      );
      return {
        kind: "success",
        message: "Calendario propio creado. Agregá las franjas del recurso.",
      };
    case "deleteCalendar":
      await changeCalendar(
        tenantId,
        `/resources/${id}/calendar`,
        "DELETE",
        userId,
        key,
      );
      return {
        kind: "success",
        message: "El recurso volvió a heredar el horario base.",
      };
    case "createException": {
      const start = values.get("start");
      const end = values.get("end");
      const reason = values.get("reason");
      if (
        typeof start !== "string" ||
        typeof end !== "string" ||
        typeof reason !== "string"
      ) {
        return error("Completá los datos de la excepción.");
      }
      const timezone = await getCalendarTimezone(tenantId);
      const startAt = toCalendarInstant(start, timezone, true);
      const endAt = toCalendarInstant(end, timezone, true);
      if (!startAt || !endAt)
        return error(
          "Ingresá fechas y horas válidas en la zona horaria del negocio.",
        );
      const body = {
        calendarId: id,
        kind: values.get("kind"),
        startAt,
        endAt,
        reason: reason.trim() || null,
      };
      if (!isExceptionInput(body))
        return error(
          "Elegí el tipo, un fin posterior al inicio y un motivo de hasta 500 caracteres.",
        );
      await changeCalendar(
        tenantId,
        "/availability-exceptions",
        "POST",
        userId,
        key,
        body,
      );
      return { kind: "success", message: "Excepción guardada." };
    }
    case "deleteException":
      await changeCalendar(
        tenantId,
        `/availability-exceptions/${id}`,
        "DELETE",
        userId,
        key,
      );
      return { kind: "success", message: "Excepción quitada." };
  }
}

export async function updateCalendar(
  tenantId: string,
  userId: string | null,
  command: CalendarCommand,
  id: string,
  _state: CalendarResult | null,
  values: FormData,
): Promise<CalendarResult> {
  try {
    const permission = await getCalendarPermissions(tenantId);
    if (!permission.canEdit || permission.userId !== userId)
      return error("No tenés permiso para editar horarios.");
    if (!uuidSchema.safeParse(id).success)
      return error("Elegí un calendario o recurso válido.");
    const key = idempotencyKeySchema.safeParse(values.get("requestKey"));
    if (!key.success) return error("Volvé a enviar el cambio.");
    const result = await runChange(
      tenantId,
      userId,
      command,
      id,
      key.data,
      values,
    );
    if (result.kind === "success")
      revalidatePath(`/crm/${tenantId}/settings/calendars`);
    return result;
  } catch (cause) {
    return mutationError(cause);
  }
}
