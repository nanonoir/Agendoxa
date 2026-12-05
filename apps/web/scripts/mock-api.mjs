import { createServer } from "node:http";
import { problemSchema, publicServiceListSchema } from "@agendoxa/shared";

const host = "127.0.0.1";
const port = 3101;
const catalogPath = /^\/api\/v1\/public\/businesses\/([^/]+)\/services$/;

const catalog = publicServiceListSchema.parse({
  items: [
    {
      id: "00000000-0000-4000-8000-000000000103",
      name: "Corte de prueba",
      description: null,
      durationMinutes: 30,
      price: "7500.00",
    },
  ],
});

const notFound = problemSchema.parse({
  type: "urn:agendoxa:problem:not-found",
  title: "Not found",
  status: 404,
  code: "not_found",
  requestId: "mock-catalog-not-found",
});

createServer((request, response) => {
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
