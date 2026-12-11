import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { problemSchema, publicServiceListSchema } from "@agendoxa/shared";
import { handleMockAgenda } from "./mock-agenda.mjs";
import { bookingsTenantId, createMockBookings } from "./mock-bookings.mjs";
import { handleMockBookingPolicies } from "./mock-booking-policies.mjs";
import { handleMockBookingsList } from "./mock-bookings-list.mjs";
import { handleMockCalendars } from "./mock-calendars.mjs";
import { handleMockCatalog } from "./mock-catalog.mjs";
import { handleMockBusinessProfile } from "./mock-business-profile.mjs";
import { customerDirectory, handleMockCustomers } from "./mock-customers.mjs";
import { handleMockInternalNotices } from "./mock-internal-notices.mjs";
import { handleMockFreeSlots } from "./mock-free-slots.mjs";
import {
  handleMockPublicBusiness,
  publicBusinesses,
} from "./mock-public-business.mjs";
import { handleMockWhatsAppSettings } from "./mock-whatsapp-settings.mjs";
import { handleMockStaffAccess } from "./mock-staff-access.mjs";
import {
  handleMockSession,
  handleMockSessionMeFallback,
} from "./mock-session.mjs";

// A `newCustomer` booking lands in the OPE-04 customer directory.
const handleMockBookings = createMockBookings(customerDirectory);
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

const emptyCatalog = publicServiceListSchema.parse({ items: [] });

const notFound = problemSchema.parse({
  type: "urn:agendoxa:problem:not-found",
  title: "Not found",
  status: 404,
  code: "not_found",
  requestId: "mock-catalog-not-found",
});

createServer(async (request, response) => {
  if (await handleMockAgenda(request, response)) return;
  // OPE-02 answers 404 to every tenant but its own, so OPE-04 history for the
  // empty, Club Norte and no-permission tenants must be served before it.
  if (
    !request.url?.startsWith(`/api/v1/tenants/${bookingsTenantId}/`) &&
    handleMockBookingsList(request, response)
  )
    return;
  if (await handleMockBookings(request, response)) return;
  // OPE-02 form reads: free slots, services and their compatible resources.
  if (handleMockFreeSlots(request, response)) return;
  if (await handleMockSession(request, response)) return;
  if (await handleMockWhatsAppSettings(request, response)) return;
  if (await handleMockStaffAccess(request, response)) return;
  if (await handleMockBookingPolicies(request, response)) return;
  if (await handleMockCalendars(request, response)) return;
  if (await handleMockCatalog(request, response)) return;
  if (await handleMockBusinessProfile(request, response)) return;
  if (await handleMockCustomers(request, response)) return;
  if (handleMockInternalNotices(request, response)) return;
  if (handleMockPublicBusiness(request, response)) return;
  if (await handleMockSessionMeFallback(request, response)) return;

  const [path] = (request.url ?? "").split("?", 1);
  const match = catalogPath.exec(path);

  // The other landing demos (WEB-01) have no published services yet.
  const services =
    match?.[1] === "demo-barber"
      ? catalog
      : publicBusinesses.has(match?.[1])
        ? emptyCatalog
        : undefined;

  if (request.method === "GET" && services) {
    response.writeHead(200, {
      "Content-Type": "application/json",
      "Cache-Control": "public, max-age=300",
    });
    response.end(JSON.stringify(services));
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
