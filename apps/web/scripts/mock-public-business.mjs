import { problemSchema } from "@agendoxa/shared";

// GET /public/businesses/{slug} from CON-02 (OpenAPI 0.5.0, MSG-01). Each
// synthetic business shows a different WhatsApp scenario. None of the links
// is a default: general and resource-scoped links are listed explicitly.
const profilePath = /^\/api\/v1\/public\/businesses\/([^/]+)$/;
const timezone = "America/Argentina/Buenos_Aires";

function hours(weekdays, ranges) {
  return weekdays.flatMap((weekday) =>
    ranges.map(([startTime, endTime]) => ({ weekday, startTime, endTime })),
  );
}

export const publicBusinesses = new Map(
  [
    {
      name: "Barbería demo",
      slug: "demo-barber",
      timezone,
      branding: "Barbería de barrio",
      location: {
        address: "San Martín 1234, Corrientes",
        mapsUrl: "https://maps.google.com/?q=San+Mart%C3%ADn+1234+Corrientes",
      },
      whatsappLinks: [
        { url: "https://wa.me/5493794000000", scope: "GENERAL", resources: [] },
        {
          url: "https://wa.me/5493794000001",
          scope: "RESOURCE",
          resources: [
            { id: "1f3a5c7e-9b2d-4f6a-8c1e-3a5c7e9b2d4f", name: "Martín" },
            { id: "2a4c6e8b-0d2f-4a6c-8e0b-2d4f6a8c0e2b", name: "Sofía" },
          ],
        },
      ],
      regularHours: [
        ...hours(
          ["TUESDAY", "WEDNESDAY", "THURSDAY", "FRIDAY"],
          [
            ["09:00", "13:00"],
            ["16:00", "20:00"],
          ],
        ),
        ...hours(["SATURDAY"], [["09:00", "14:00"]]),
      ],
    },
    {
      name: "Club demo",
      slug: "demo-club",
      timezone,
      branding: null,
      location: null,
      whatsappLinks: [
        {
          url: "https://wa.me/5493794000010",
          scope: "RESOURCE",
          resources: [
            { id: "3b5d7f9a-1c3e-4a5b-9d7f-1a3c5e7b9d1f", name: "Cancha 1" },
          ],
        },
        {
          url: "https://wa.me/5493794000011",
          scope: "RESOURCE",
          resources: [
            { id: "4c6e8a0b-2d4f-4b6c-8e0a-2b4d6f8a0c2e", name: "Cancha 2" },
            { id: "5d7f9b1c-3e5a-4c7d-9f1b-3c5e7a9b1d3f", name: "Cancha 3" },
          ],
        },
      ],
      regularHours: hours(
        [
          "MONDAY",
          "TUESDAY",
          "WEDNESDAY",
          "THURSDAY",
          "FRIDAY",
          "SATURDAY",
          "SUNDAY",
        ],
        [["08:00", "23:00"]],
      ),
    },
    {
      name: "Estudio demo",
      slug: "demo-studio",
      timezone,
      branding: "Uñas y pestañas",
      location: { address: "Junín 456, Corrientes", mapsUrl: null },
      whatsappLinks: [],
      regularHours: [],
    },
  ].map((profile) => [profile.slug, profile]),
);

const notFound = problemSchema.parse({
  type: "urn:agendoxa:problem:not-found",
  title: "Not found",
  status: 404,
  code: "not_found",
  requestId: "mock-public-business-not-found",
});

/** Answers the landing profile route; returns false for any other request. */
export function handleMockPublicBusiness(request, response) {
  const [path] = (request.url ?? "").split("?", 1);
  const match = profilePath.exec(path);
  if (request.method !== "GET" || !match) return false;

  const profile = publicBusinesses.get(match[1]);
  if (profile) {
    // Public and cacheable: no session is read and no cookie is set.
    response.writeHead(200, {
      "Content-Type": "application/json",
      "Cache-Control": "public, max-age=300",
    });
    response.end(JSON.stringify(profile));
    return true;
  }

  response.writeHead(404, {
    "Content-Type": "application/problem+json",
    "Cache-Control": "no-store",
    "X-Request-Id": notFound.requestId,
  });
  response.end(JSON.stringify(notFound));
  return true;
}
