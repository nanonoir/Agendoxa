import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { problemSchema, publicServiceListSchema } from "@agendoxa/shared";
import { handleMockBookingPolicies } from "./mock-booking-policies.mjs";
import { handleMockCalendars } from "./mock-calendars.mjs";
import { handleMockBusinessProfile } from "./mock-business-profile.mjs";
import { handleMockCustomers } from "./mock-customers.mjs";
import { handleMockWhatsAppSettings } from "./mock-whatsapp-settings.mjs";
import { handleMockStaffAccess } from "./mock-staff-access.mjs";

const host = "127.0.0.1";
const port = 3101;
const catalogPath = /^\/api\/v1\/public\/businesses\/([^/]+)\/services$/;

// Shared success example, also checked by the API contract tests (INT-01).
// Resolved from this file, not from the working directory.
const catalogFixture = new URL(
  "../../../packages/shared/fixtures/public-service-list.success.json",
  import.meta.url,
);
const catalog = publicServiceListSchema.parse(
  JSON.parse(readFileSync(catalogFixture, "utf8")),
);

const notFound = problemSchema.parse({
  type: "urn:agendoxa:problem:not-found",
  title: "Not found",
  status: 404,
  code: "not_found",
  requestId: "mock-catalog-not-found",
});

createServer(async (request, response) => {
  if (await handleMockWhatsAppSettings(request, response)) return;
  if (await handleMockStaffAccess(request, response)) return;
  if (await handleMockBookingPolicies(request, response)) return;
  if (await handleMockCalendars(request, response)) return;
  if (await handleMockBusinessProfile(request, response)) return;
  if (await handleMockCustomers(request, response)) return;

  const [path] = (request.url ?? "").split("?", 1);
  const match = catalogPath.exec(path);

  if (request.method === "GET" && match?.[1] === "demo-barber") {
    response.writeHead(200, {
      "Content-Type": "application/json",
      "Cache-Control": "public, max-age=300",
    });
    response.end(JSON.stringify(catalog));
    return;
  }

  response.writeHead(404, {
    "Content-Type": "application/problem+json",
    "Cache-Control": "no-store",
    "X-Request-Id": notFound.requestId,
  });
  response.end(JSON.stringify(notFound));
}).listen(port, host, () => {
  console.log(`Mock API listening at http://${host}:${port}`);
});
