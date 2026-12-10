"use server";

import { problemSchema } from "@agendoxa/shared";
import { revalidatePath } from "next/cache";
import { ApiHttpError } from "@/lib/api/http-client";
import {
  requireStaffAdmin,
  writeStaffAccess,
} from "@/lib/api/mock-staff-access";
import {
  buildStaffRequest,
  staffErrorMessage,
  type StaffCommand,
  type StaffResult,
} from "@/lib/api/staff-request";

// The CFG-05 mock path only. With a real session the forms write from the
// browser (`staff-client.ts`): the CSRF token and Idempotency-Key live there.
export type StaffAction = (
  previous: StaffResult | null,
  form: FormData,
) => Promise<StaffResult>;

function failure(error: unknown): StaffResult {
  if (error instanceof ApiHttpError) {
    const problem = problemSchema.safeParse(error.body);
    return {
      kind: "error",
      message: staffErrorMessage(
        error.status,
        problem.success ? problem.data.reason : undefined,
      ),
    };
  }
  return { kind: "error", message: staffErrorMessage(0) };
}

export async function updateStaffAccess(
  tenantId: string,
  command: StaffCommand,
  id: string,
  _previous: StaffResult | null,
  form: FormData,
) {
  try {
    await requireStaffAdmin(tenantId);
    const request = buildStaffRequest(command, id, form);
    if (!request.ok)
      return { kind: "error", message: request.message } as const;
    await writeStaffAccess(
      tenantId,
      request.path,
      request.method,
      request.body,
    );
    revalidatePath(`/crm/${tenantId}/settings/staff`);
    return { kind: "ok", message: request.success } as const;
  } catch (error) {
    return failure(error);
  }
}
