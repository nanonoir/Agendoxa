"use server";

import {
  applyRestrictionRequestSchema,
  createCustomerRequestSchema,
  idempotencyKeySchema,
  phoneE164Schema,
  problemSchema,
  removeRestrictionRequestSchema,
  updateCustomerRequestSchema,
  uuidSchema,
} from "@agendoxa/shared";
import { revalidatePath } from "next/cache";
import {
  applyCustomerRestriction,
  createCustomer,
  getCustomerPermissions,
  removeCustomerRestriction,
  updateCustomer,
  type CustomerMutation,
} from "@/lib/api/customers";
import { ApiHttpError } from "@/lib/api/http-client";

export type CustomerActionResult = {
  kind: "ok" | "error";
  message: string;
  createdCustomerId?: string;
  fieldErrors?: Record<string, string>;
  retrySameRequest?: boolean;
};

export type CustomerAction = (
  previous: CustomerActionResult | null,
  formData: FormData,
) => Promise<CustomerActionResult>;

export type CustomerCommand =
  | "createCustomer"
  | "updateCustomer"
  | "applyRestriction"
  | "removeRestriction";

function fail(
  message: string,
  fieldErrors?: Record<string, string>,
): CustomerActionResult {
  return { kind: "error", message, fieldErrors };
}

function readString(form: FormData, key: string): string {
  const raw = form.get(key);
  return typeof raw === "string" ? raw : "";
}

function charCount(value: string): number {
  return Array.from(value).length;
}

function mapWriteError(
  error: unknown,
  command: CustomerCommand,
): CustomerActionResult {
  if (error instanceof ApiHttpError) {
    const parsed = problemSchema.safeParse(error.body);
    const problem = parsed.success ? parsed.data : undefined;
    const reason = problem?.reason;

    if (error.status === 401 || error.status === 403) {
      return fail(
        command === "applyRestriction" || command === "removeRestriction"
          ? "No tenés permiso para administrar restricciones de clientes."
          : "No tenés permiso para crear o editar clientes.",
      );
    }
    if (error.status === 404) {
      return fail("El cliente ya no está disponible en este negocio.");
    }
    if (error.status === 400) {
      const fieldErrors: Record<string, string> = {};
      for (const issue of problem?.errors ?? []) {
        const key = issue.path.replace(/^\//, "");
        if (key && !fieldErrors[key]) {
          fieldErrors[key] =
            key === "phone"
              ? "Ingresá un teléfono válido en formato internacional E.164 (por ejemplo, +5491122334455)."
              : "Revisá este campo.";
        }
      }
      return fail(
        "Revisá los datos ingresados e intentá nuevamente.",
        Object.keys(fieldErrors).length ? fieldErrors : undefined,
      );
    }
    if (error.status === 422) {
      if (reason === "phone_change_not_supported") {
        return fail(
          "Este cliente ya tiene un teléfono registrado y no se puede cambiar desde el CRM.",
          { phone: "No se puede modificar un teléfono ya asignado." },
        );
      }
      return fail("Una regla de negocio rechazó la operación solicitada.");
    }
    if (error.status === 409) {
      if (reason === "phone_already_registered") {
        return fail(
          "Ya existe otro cliente registrado con ese teléfono en este negocio.",
          { phone: "Ese teléfono ya pertenece a otro cliente del negocio." },
        );
      }
      if (reason === "no_active_restriction") {
        return fail(
          "El cliente ya no tiene una restricción activa para quitar. Recargá la ficha.",
        );
      }
      if (reason === "idempotency_key_reused") {
        return fail(
          "La solicitud reutilizó una clave con datos distintos. Volvé a enviar el formulario.",
        );
      }
      if (
        reason === "idempotency_request_in_progress" ||
        reason === "resource_busy"
      ) {
        return {
          ...fail(
            "La operación todavía está en curso o el negocio está ocupado. Esperá un momento antes de reintentar.",
          ),
          retrySameRequest: true,
        };
      }
      return fail(
        "Los datos cambiaron en el servidor. Recargá la pantalla y volvé a intentar.",
      );
    }
    if (error.status < 500 && error.status !== 408 && error.status !== 429) {
      return fail("No pudimos guardar los cambios. Revisá la solicitud.");
    }
  }

  return {
    ...fail(
      "No pudimos confirmar el resultado. Reintentá el mismo envío para recuperarlo.",
    ),
    retrySameRequest: true,
  };
}

async function executeCommand(
  tenantId: string,
  command: CustomerCommand,
  customerId: string,
  form: FormData,
  mutation: CustomerMutation,
): Promise<CustomerActionResult> {
  switch (command) {
    case "createCustomer": {
      const fullName = readString(form, "fullName").trim();
      const rawPhone = readString(form, "phone").trim();
      const phone = rawPhone.length > 0 ? rawPhone : null;

      const fieldErrors: Record<string, string> = {};
      if (charCount(fullName) < 1 || charCount(fullName) > 120) {
        fieldErrors.fullName = "Ingresá un nombre de entre 1 y 120 caracteres.";
      }
      if (phone !== null && !phoneE164Schema.safeParse(phone).success) {
        fieldErrors.phone =
          "Ingresá un teléfono en formato E.164 (por ejemplo, +5491122334455) o dejalo vacío.";
      }
      if (Object.keys(fieldErrors).length > 0) {
        return fail(
          "Corregí los campos marcados antes de guardar.",
          fieldErrors,
        );
      }

      const parsed = createCustomerRequestSchema.safeParse({ fullName, phone });
      if (!parsed.success) {
        return fail("Corregí los campos marcados antes de guardar.");
      }

      const created = await createCustomer(tenantId, parsed.data, mutation);
      return {
        kind: "ok",
        message: phone
          ? "Cliente creado con teléfono registrado."
          : "Cliente creado sin teléfono (no recibirá avisos automáticos).",
        createdCustomerId: created.id,
      };
    }

    case "updateCustomer": {
      if (!uuidSchema.safeParse(customerId).success) {
        return fail("El cliente indicado no es válido.");
      }
      const fullName = readString(form, "fullName").trim();
      const rawPhone = readString(form, "phone").trim();
      const canAddPhone = readString(form, "canAddPhone") === "true";

      const fieldErrors: Record<string, string> = {};
      if (charCount(fullName) < 1 || charCount(fullName) > 120) {
        fieldErrors.fullName = "Ingresá un nombre de entre 1 y 120 caracteres.";
      }
      if (
        canAddPhone &&
        rawPhone.length > 0 &&
        !phoneE164Schema.safeParse(rawPhone).success
      ) {
        fieldErrors.phone =
          "Ingresá un teléfono en formato E.164 (por ejemplo, +5491122334455).";
      }
      if (Object.keys(fieldErrors).length > 0) {
        return fail(
          "Corregí los campos marcados antes de guardar.",
          fieldErrors,
        );
      }

      const payload: { fullName: string; phone?: string } = { fullName };
      if (canAddPhone && rawPhone.length > 0) {
        payload.phone = rawPhone;
      }

      const parsed = updateCustomerRequestSchema.safeParse(payload);
      if (!parsed.success) {
        return fail("Corregí los campos marcados antes de guardar.");
      }

      await updateCustomer(tenantId, customerId, parsed.data, mutation);
      return {
        kind: "ok",
        message: "Datos del cliente actualizados.",
      };
    }

    case "applyRestriction": {
      if (!uuidSchema.safeParse(customerId).success) {
        return fail("El cliente indicado no es válido.");
      }
      const kind = readString(form, "kind");
      const reason = readString(form, "reason").trim();

      const fieldErrors: Record<string, string> = {};
      if (kind !== "FULL_PREPAYMENT" && kind !== "BLOCKED") {
        fieldErrors.kind = "Elegí el tipo de restricción a aplicar.";
      }
      if (charCount(reason) < 1 || charCount(reason) > 500) {
        fieldErrors.reason = "Ingresá un motivo de entre 1 y 500 caracteres.";
      }
      if (Object.keys(fieldErrors).length > 0) {
        return fail(
          "Completá los datos de la restricción antes de confirmar.",
          fieldErrors,
        );
      }

      const parsed = applyRestrictionRequestSchema.safeParse({ kind, reason });
      if (!parsed.success) {
        return fail("Completá los datos de la restricción antes de confirmar.");
      }

      await applyCustomerRestriction(
        tenantId,
        customerId,
        parsed.data,
        mutation,
      );
      return {
        kind: "ok",
        message:
          kind === "BLOCKED"
            ? "Restricción BLOCKED aplicada. Para dar un turno desde el CRM se requiere confirmar la excepción."
            : "Restricción de pago total requerido (100%) aplicada.",
      };
    }

    case "removeRestriction": {
      if (!uuidSchema.safeParse(customerId).success) {
        return fail("El cliente indicado no es válido.");
      }
      const reason = readString(form, "reason").trim();

      if (charCount(reason) < 1 || charCount(reason) > 500) {
        return fail("Ingresá el motivo del levantamiento.", {
          reason: "Ingresá un motivo de entre 1 y 500 caracteres.",
        });
      }

      const parsed = removeRestrictionRequestSchema.safeParse({ reason });
      if (!parsed.success) {
        return fail("Ingresá un motivo válido para quitar la restricción.");
      }

      await removeCustomerRestriction(
        tenantId,
        customerId,
        parsed.data,
        mutation,
      );
      return {
        kind: "ok",
        message:
          "Restricción quitada. Quedó registrada en el historial del cliente.",
      };
    }
  }
}

export async function runCustomerAction(
  tenantId: string,
  command: CustomerCommand,
  customerId: string,
  userId: string | null,
  _previous: CustomerActionResult | null,
  formData: FormData,
): Promise<CustomerActionResult> {
  try {
    const key = idempotencyKeySchema.safeParse(
      readString(formData, "idempotencyKey"),
    );
    if (!key.success)
      return fail("El envío no es válido. Volvé a abrir la pantalla.");
    const permissions = await getCustomerPermissions(tenantId);
    const needsRestrict =
      command === "applyRestriction" || command === "removeRestriction";
    if (needsRestrict && !permissions.canRestrict) {
      return fail(
        "No tenés permiso para administrar restricciones de clientes.",
      );
    }
    if (!needsRestrict && !permissions.canManage) {
      return fail("No tenés permiso para crear o editar clientes.");
    }

    if (permissions.userId !== userId) {
      return fail(
        "Cambió la sesión. Volvé a abrir la pantalla antes de guardar.",
      );
    }

    const result = await executeCommand(
      tenantId,
      command,
      customerId,
      formData,
      { key: key.data, userId },
    );
    if (result.kind === "ok") {
      revalidatePath(`/crm/${tenantId}/customers`);
      if (customerId) {
        revalidatePath(`/crm/${tenantId}/customers/${customerId}`);
      }
    }
    return result;
  } catch (error) {
    return mapWriteError(error, command);
  }
}
