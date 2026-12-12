"use server";

import { randomUUID } from "node:crypto";
import {
  catalogIdempotencyKeySchema,
  createResourceRequestSchema,
  createServiceRequestSchema,
  moneySchema,
  problemSchema,
  updateResourceRequestSchema,
  updateServiceRequestSchema,
  uuidSchema,
} from "@agendoxa/shared";
import { revalidatePath } from "next/cache";
import { ApiHttpError } from "@/lib/api/http-client";
import {
  createCatalogResource,
  createCatalogService,
  getCatalogPermissions,
  linkCatalogServiceResource,
  unlinkCatalogServiceResource,
  updateCatalogResource,
  updateCatalogService,
  type CatalogMutation,
} from "@/lib/api/mock-catalog";

export type CatalogActionResult = {
  kind: "ok" | "error";
  message: string;
  fieldErrors?: Record<string, string>;
};

export type CatalogAction = (
  previous: CatalogActionResult | null,
  formData: FormData,
) => Promise<CatalogActionResult>;

export type CatalogCommand =
  | "createService"
  | "updateService"
  | "toggleServiceActive"
  | "createResource"
  | "updateResource"
  | "toggleResourceActive"
  | "linkResource"
  | "unlinkResource";

function fail(
  message: string,
  fieldErrors?: Record<string, string>,
): CatalogActionResult {
  return { kind: "error", message, fieldErrors };
}

function readString(form: FormData, key: string): string {
  const raw = form.get(key);
  return typeof raw === "string" ? raw : "";
}

function parseMoneyInput(raw: string): string | null {
  const trimmed = raw.trim().replace(",", ".");
  if (!/^\d+(?:\.\d{1,2})?$/.test(trimmed)) return null;
  const [integer, decimals = ""] = trimmed.split(".");
  const formatted = `${integer}.${decimals.padEnd(2, "0")}`;
  return moneySchema.safeParse(formatted).success ? formatted : null;
}

function parseDurationInput(raw: string): number | null {
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) return null;
  const parsed = Number.parseInt(trimmed, 10);
  return Number.isSafeInteger(parsed) && parsed >= 1 && parsed <= 1440
    ? parsed
    : null;
}

function parsePreferenceOrderInput(
  raw: string,
): { ok: true; value: number | null } | { ok: false } {
  const trimmed = raw.trim();
  if (trimmed === "") return { ok: true, value: null };
  if (!/^\d+$/.test(trimmed)) return { ok: false };
  const parsed = Number.parseInt(trimmed, 10);
  if (!Number.isSafeInteger(parsed) || parsed < 0 || parsed > 2147483647) {
    return { ok: false };
  }
  return { ok: true, value: parsed };
}

function resolveIdempotencyKey(form: FormData): string {
  const raw = readString(form, "idempotencyKey").trim();
  const parsed = catalogIdempotencyKeySchema.safeParse(raw);
  return parsed.success ? parsed.data : `cfg02-${randomUUID()}`;
}

function mapWriteError(error: unknown): CatalogActionResult {
  if (error instanceof ApiHttpError) {
    const parsed = problemSchema.safeParse(error.body);
    const problem = parsed.success ? parsed.data : undefined;
    const reason = problem?.reason;

    if (error.status === 401 || error.status === 403) {
      return fail("No tenés permiso para modificar servicios ni recursos.");
    }
    if (error.status === 404) {
      return fail(
        "El servicio o recurso ya no está disponible en este negocio.",
      );
    }
    if (error.status === 400) {
      const fieldErrors: Record<string, string> = {};
      for (const issue of problem?.errors ?? []) {
        const key = issue.path.replace(/^\//, "");
        if (key && !fieldErrors[key]) {
          fieldErrors[key] = "Revisá este campo.";
        }
      }
      return fail(
        "Revisá los datos ingresados e intentá nuevamente.",
        Object.keys(fieldErrors).length ? fieldErrors : undefined,
      );
    }
    if (error.status === 422) {
      if (reason === "inactive_service") {
        return fail(
          "No podés vincular recursos a un servicio inactivo. Reactivalo primero si corresponde.",
        );
      }
      if (reason === "inactive_resource") {
        return fail(
          "No podés vincular un recurso inactivo. Reactivalo primero si corresponde.",
        );
      }
      if (reason === "incompatible_resource") {
        return fail(
          "El recurso seleccionado no es compatible con el servicio.",
        );
      }
      return fail("Una regla de negocio rechazó el cambio solicitado.");
    }
    if (error.status === 409) {
      if (reason === "idempotency_key_reused") {
        return fail(
          "La solicitud duplicó una clave con datos distintos. Volvé a enviar el formulario.",
        );
      }
      if (reason === "idempotency_request_in_progress") {
        return fail(
          "La solicitud anterior todavía está en curso. Esperá un momento y recargá.",
        );
      }
      if (reason === "resource_busy") {
        return fail(
          "El negocio está procesando otro cambio en este momento. Intentá de nuevo.",
        );
      }
      return fail(
        "Los datos cambiaron en el servidor. Recargá la pantalla y volvé a intentar.",
      );
    }
  }

  return fail(
    "No pudimos guardar los cambios por un problema de conexión. Intentá nuevamente.",
  );
}

async function executeCommand(
  tenantId: string,
  command: CatalogCommand,
  targetId: string,
  form: FormData,
  mutation: CatalogMutation,
): Promise<CatalogActionResult> {
  switch (command) {
    case "createService":
    case "updateService": {
      const name = readString(form, "name").trim();
      const rawDescription = readString(form, "description").trim();
      const description = rawDescription.length > 0 ? rawDescription : null;
      const duration = parseDurationInput(readString(form, "durationMinutes"));
      const price = parseMoneyInput(readString(form, "price"));

      const fieldErrors: Record<string, string> = {};
      if (name.length < 1 || name.length > 120 || name.includes("\u0000")) {
        fieldErrors.name = "Ingresá un nombre de entre 1 y 120 caracteres.";
      }
      if (rawDescription.length > 2000 || rawDescription.includes("\u0000")) {
        fieldErrors.description =
          "La descripción no puede superar los 2000 caracteres.";
      }
      if (duration === null) {
        fieldErrors.durationMinutes =
          "Ingresá una duración entera entre 1 y 1440 minutos.";
      }
      if (price === null) {
        fieldErrors.price =
          "Ingresá un precio válido sin ceros iniciales, de hasta 10 dígitos enteros y 2 decimales (por ejemplo, 7500.00).";
      }
      if (Object.keys(fieldErrors).length > 0) {
        return fail(
          "Corregí los campos marcados antes de guardar.",
          fieldErrors,
        );
      }

      if (command === "createService") {
        const parsed = createServiceRequestSchema.safeParse({
          name,
          description,
          durationMinutes: duration,
          price,
        });
        if (!parsed.success) {
          return fail("Corregí los campos marcados antes de guardar.");
        }
        await createCatalogService(tenantId, parsed.data, mutation);
        return { kind: "ok", message: "Servicio creado." };
      }

      if (!uuidSchema.safeParse(targetId).success) {
        return fail("El servicio indicado no es válido.");
      }
      const parsedPatch = updateServiceRequestSchema.safeParse({
        name,
        description,
        durationMinutes: duration,
        price,
      });
      if (!parsedPatch.success) {
        return fail("Corregí los campos marcados antes de guardar.");
      }
      await updateCatalogService(
        tenantId,
        targetId,
        parsedPatch.data,
        mutation,
      );
      return {
        kind: "ok",
        message:
          "Servicio actualizado. El nuevo precio aplica solo a reservas nuevas.",
      };
    }

    case "toggleServiceActive": {
      if (!uuidSchema.safeParse(targetId).success) {
        return fail("El servicio indicado no es válido.");
      }
      const nextActive = readString(form, "nextActive") === "true";
      await updateCatalogService(
        tenantId,
        targetId,
        { isActive: nextActive },
        mutation,
      );
      return {
        kind: "ok",
        message: nextActive
          ? "Servicio reactivado para nuevas reservas."
          : "Servicio desactivado. Las reservas existentes se conservan sin cambios.",
      };
    }

    case "createResource": {
      const name = readString(form, "name").trim();
      const kind = readString(form, "kind");
      const preferenceOrder = parsePreferenceOrderInput(
        readString(form, "preferenceOrder"),
      );

      const fieldErrors: Record<string, string> = {};
      if (name.length < 1 || name.length > 120 || name.includes("\u0000")) {
        fieldErrors.name = "Ingresá un nombre de entre 1 y 120 caracteres.";
      }
      if (kind !== "PROFESSIONAL" && kind !== "PHYSICAL") {
        fieldErrors.kind = "Elegí si es profesional o espacio físico.";
      }
      if (!preferenceOrder.ok) {
        fieldErrors.preferenceOrder =
          "El orden de preferencia debe ser un entero mayor o igual a 0, o quedar vacío.";
      }
      if (Object.keys(fieldErrors).length > 0) {
        return fail(
          "Corregí los campos marcados antes de guardar.",
          fieldErrors,
        );
      }

      const parsed = createResourceRequestSchema.safeParse({
        name,
        kind,
        preferenceOrder: preferenceOrder.ok ? preferenceOrder.value : null,
      });
      if (!parsed.success) {
        return fail("Corregí los campos marcados antes de guardar.");
      }
      await createCatalogResource(tenantId, parsed.data, mutation);
      return { kind: "ok", message: "Recurso creado." };
    }

    case "updateResource": {
      if (!uuidSchema.safeParse(targetId).success) {
        return fail("El recurso indicado no es válido.");
      }
      const name = readString(form, "name").trim();
      const preferenceOrder = parsePreferenceOrderInput(
        readString(form, "preferenceOrder"),
      );

      const fieldErrors: Record<string, string> = {};
      if (name.length < 1 || name.length > 120 || name.includes("\u0000")) {
        fieldErrors.name = "Ingresá un nombre de entre 1 y 120 caracteres.";
      }
      if (!preferenceOrder.ok) {
        fieldErrors.preferenceOrder =
          "El orden de preferencia debe ser un entero mayor o igual a 0, o quedar vacío.";
      }
      if (Object.keys(fieldErrors).length > 0) {
        return fail(
          "Corregí los campos marcados antes de guardar.",
          fieldErrors,
        );
      }

      const parsedPatch = updateResourceRequestSchema.safeParse({
        name,
        preferenceOrder: preferenceOrder.ok ? preferenceOrder.value : null,
      });
      if (!parsedPatch.success) {
        return fail("Corregí los campos marcados antes de guardar.");
      }
      await updateCatalogResource(
        tenantId,
        targetId,
        parsedPatch.data,
        mutation,
      );
      return { kind: "ok", message: "Recurso actualizado." };
    }

    case "toggleResourceActive": {
      if (!uuidSchema.safeParse(targetId).success) {
        return fail("El recurso indicado no es válido.");
      }
      const nextActive = readString(form, "nextActive") === "true";
      await updateCatalogResource(
        tenantId,
        targetId,
        { isActive: nextActive },
        mutation,
      );
      return {
        kind: "ok",
        message: nextActive
          ? "Recurso reactivado para nuevas reservas."
          : "Recurso desactivado. Las reservas existentes se conservan sin cambios.",
      };
    }

    case "linkResource":
    case "unlinkResource": {
      const resourceId = readString(form, "resourceId");
      if (
        !uuidSchema.safeParse(targetId).success ||
        !uuidSchema.safeParse(resourceId).success
      ) {
        return fail("Elegí un servicio y un recurso válidos.");
      }
      if (command === "linkResource") {
        await linkCatalogServiceResource(
          tenantId,
          targetId,
          resourceId,
          mutation,
        );
        return { kind: "ok", message: "Recurso vinculado al servicio." };
      }
      await unlinkCatalogServiceResource(
        tenantId,
        targetId,
        resourceId,
        mutation,
      );
      return {
        kind: "ok",
        message:
          "Recurso desvinculado. Las reservas ya existentes no se modifican.",
      };
    }
  }
}

export async function runCatalogAction(
  tenantId: string,
  userId: string | null,
  command: CatalogCommand,
  targetId: string,
  _previous: CatalogActionResult | null,
  formData: FormData,
): Promise<CatalogActionResult> {
  try {
    const permissions = await getCatalogPermissions(tenantId);
    if (!permissions.canManage || permissions.userId !== userId) {
      return fail("No tenés permiso para modificar servicios ni recursos.");
    }
    const result = await executeCommand(tenantId, command, targetId, formData, {
      userId,
      key: resolveIdempotencyKey(formData),
    });
    if (result.kind === "ok") {
      revalidatePath(`/crm/${tenantId}/settings/catalog`);
    }
    return result;
  } catch (error) {
    return mapWriteError(error);
  }
}
