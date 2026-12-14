import "server-only";

import {
  internalNoticePageSchema,
  uuidSchema,
  type InternalNoticePage,
} from "@agendoxa/shared";
import { bookingFailure, type BookingFailure } from "./bookings-contract.mjs";
import { bookingsEnabled } from "./bookings";
import {
  ApiHttpError,
  ApiNetworkError,
  requestAuthenticatedJson,
} from "./http-client";
import { readSingleSessionCookie } from "./session";

export type InternalNoticesResult =
  | { ok: true; value: InternalNoticePage }
  | { ok: false; failure: BookingFailure };

const NOTICE_PAGE_SIZE = 20;

// Internal notices of committed WhatsApp changes (NOT-01). Read-only: the API
// authorizes `schedule.view` again on every request, so hiding the page for
// other roles is usability only (API-DM-08).
export async function listInternalNotices(
  tenantId: string,
  cursor?: string,
): Promise<InternalNoticesResult> {
  if (!bookingsEnabled() || !uuidSchema.safeParse(tenantId).success)
    return { ok: false, failure: { kind: "not_found" } };
  const search = new URLSearchParams({ limit: String(NOTICE_PAGE_SIZE) });
  if (cursor) search.set("cursor", cursor);
  try {
    const { token } = await readSingleSessionCookie();
    if (!token) throw new ApiHttpError(401, undefined);
    const data = await requestAuthenticatedJson(
      `/api/v1/tenants/${tenantId}/internal-notices?${search}`,
      token,
      { signal: AbortSignal.timeout(5_000) },
    );
    return { ok: true, value: internalNoticePageSchema.parse(data) };
  } catch (cause) {
    if (cause instanceof ApiHttpError)
      return { ok: false, failure: bookingFailure(cause.status, cause.body) };
    if (cause instanceof ApiNetworkError)
      return {
        ok: false,
        failure: { kind: "unavailable", retryWithSameKey: true },
      };
    throw cause;
  }
}
