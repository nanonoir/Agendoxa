"use server";

import { ApiHttpError } from "@/lib/api/http-client";
import {
  buildProfileUpdate,
  profileErrorMessage,
} from "@/lib/api/profile-request";
import {
  getBusinessProfilePermissions,
  updateBusinessProfile,
  type BusinessProfile,
} from "@/lib/api/mock-business-profile";

export type ProfileSaveResult =
  | { kind: "saved"; profile: BusinessProfile }
  | { kind: "validation"; errors: { name?: string; branding?: string } }
  | { kind: "error"; message: string };

// Mock-only write (CFG_01_MOCK_PROFILE). The real API is written from the
// browser (profile-client.ts).
export async function saveBusinessProfile(
  tenantId: string,
  fields: FormData,
): Promise<ProfileSaveResult> {
  try {
    const { canEdit } = await getBusinessProfilePermissions(tenantId);
    if (!canEdit) throw new ApiHttpError(403, undefined);

    const built = buildProfileUpdate(fields);
    if (!built.ok) {
      if ("errors" in built)
        return { kind: "validation", errors: built.errors };
      return { kind: "error", message: "No hay cambios para guardar." };
    }
    const profile = await updateBusinessProfile(tenantId, built.update);
    return { kind: "saved", profile };
  } catch (error) {
    const status = error instanceof ApiHttpError ? error.status : 500;
    return { kind: "error", message: profileErrorMessage(status) };
  }
}
