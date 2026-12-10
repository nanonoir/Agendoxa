import {
  publicServiceListSchema,
  type PublicServiceList,
} from "@agendoxa/shared";
import { ApiHttpError, requestJson } from "./http-client";

type PublicCatalogResult =
  | ({ status: "found" } & PublicServiceList)
  | { status: "not-found" }
  | { status: "unavailable" };

/**
 * Active services of the business a landing slug names, as the API returns
 * them. A missing business (404) or rejected slug (400) is distinct from a
 * catalog that could not be loaded.
 */
export async function listPublicServices(
  slug: string,
): Promise<PublicCatalogResult> {
  try {
    const body = await requestJson(
      `/api/v1/public/businesses/${encodeURIComponent(slug)}/services`,
      { cache: "no-store" },
    );
    return { status: "found", ...publicServiceListSchema.parse(body) };
  } catch (error) {
    if (
      error instanceof ApiHttpError &&
      (error.status === 400 || error.status === 404)
    ) {
      return { status: "not-found" };
    }
    console.error(error);
    return { status: "unavailable" };
  }
}
