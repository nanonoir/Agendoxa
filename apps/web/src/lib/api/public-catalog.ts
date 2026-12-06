import {
  publicServiceListSchema,
  type PublicServiceList,
} from "@agendoxa/shared";
import { ApiHttpError, requestJson } from "./http-client";

/**
 * Active services of the business a landing slug names, as the API returns
 * them. Returns null when the API reports no such business (404) or rejects
 * the slug (400); any other failure is thrown.
 */
export async function listPublicServices(
  slug: string,
): Promise<PublicServiceList | null> {
  try {
    const body = await requestJson(
      `/api/v1/public/businesses/${encodeURIComponent(slug)}/services`,
      { cache: "no-store" },
    );
    return publicServiceListSchema.parse(body);
  } catch (error) {
    if (
      error instanceof ApiHttpError &&
      (error.status === 400 || error.status === 404)
    ) {
      return null;
    }
    throw error;
  }
}
