import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import {
  internalNoticeListQuerySchema,
  internalNoticePageSchema,
  problemSchema,
  uuidSchema,
} from "@agendoxa/shared";

// Shared NOT-01 fixture for OPE-05 (#101) consumption without backend dependency.
const fixtureUrl = new URL(
  "../../../packages/shared/fixtures/internal-notices.examples.json",
  import.meta.url,
);
const rawFixture = JSON.parse(readFileSync(fixtureUrl, "utf8"));
const samplePage = internalNoticePageSchema.parse(rawFixture.page);
const emptyPage = internalNoticePageSchema.parse(rawFixture.emptyPage);

export const internalNoticesDemoTenants = {
  withNotices: "2d4c6e8a-1b3d-4f5a-9c7e-0a2b4c6d8e01",
  empty: "7e5d3c1b-9a8f-4e6d-8c4b-2a0f1e3d5c7b",
};

const noticesPath = /^\/api\/v1\/tenants\/([^/]+)\/internal-notices$/;

function sendJson(response, status, body, headers = {}) {
  response.writeHead(status, {
    "Content-Type": "application/json",
    "Cache-Control": "no-store",
    ...headers,
  });
  response.end(JSON.stringify(body));
  return true;
}

function sendProblem(response, status, code, title, extra = {}) {
  const problem = problemSchema.parse({
    type: `urn:agendoxa:problem:${code.replaceAll("_", "-")}`,
    title,
    status,
    code,
    requestId: `mock-notices-${randomUUID()}`,
    ...extra,
  });
  return sendJson(response, status, problem, {
    "Content-Type": "application/problem+json",
    "X-Request-Id": problem.requestId,
  });
}

export function handleMockInternalNotices(request, response) {
  const url = new URL(request.url ?? "/", "http://127.0.0.1");
  const match = noticesPath.exec(url.pathname);
  if (!match || request.method !== "GET") return false;

  const tenantId = match[1];
  if (!uuidSchema.safeParse(tenantId).success) {
    return sendProblem(response, 400, "validation", "Invalid tenantId", {
      errors: [{ path: "/tenantId", message: "Invalid UUID" }],
    });
  }

  const rawQuery = Object.fromEntries(url.searchParams.entries());
  const parsedQuery = internalNoticeListQuerySchema.safeParse(rawQuery);
  if (!parsedQuery.success) {
    return sendProblem(response, 400, "validation", "Invalid query", {
      errors: parsedQuery.error.issues.map(({ path, message }) => ({
        path: ["", ...path.map(String)].join("/"),
        message,
      })),
    });
  }

  if (tenantId === internalNoticesDemoTenants.empty) {
    return sendJson(response, 200, emptyPage);
  }
  if (tenantId !== internalNoticesDemoTenants.withNotices) {
    return sendProblem(response, 404, "not_found", "Not found");
  }

  const { limit, operation, bookingId } = parsedQuery.data;
  const filtered = samplePage.items.filter((item) => {
    if (operation && item.operation !== operation) return false;
    if (bookingId && item.bookingId !== bookingId) return false;
    return true;
  });

  return sendJson(
    response,
    200,
    internalNoticePageSchema.parse({
      items: filtered.slice(0, limit),
      nextCursor: null,
    }),
  );
}
