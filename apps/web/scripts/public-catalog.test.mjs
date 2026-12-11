import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { test } from "node:test";

// Run with node --experimental-transform-types --test.
const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    // Node tests exercise the real transport without Next's server-only marker.
    if (specifier === "server-only") {
      return { url: "data:text/javascript,", shortCircuit: true };
    }
    if (specifier === "./http-client") specifier = "./http-client.ts";
    return nextResolve(specifier, context);
  },
});
const { listPublicServices } = await import("../src/lib/api/public-catalog.ts");
hooks.deregister();

test("a disconnected API is unavailable, not an empty catalog", async (t) => {
  t.mock.method(console, "error", () => {});
  t.mock.method(globalThis, "fetch", async () => {
    throw new Error("Disconnected");
  });
  assert.deepEqual(await listPublicServices("demo-barber"), {
    status: "unavailable",
  });
});

test("an unknown business remains distinct from an unavailable catalog", async (t) => {
  t.mock.method(
    globalThis,
    "fetch",
    async () => new Response(null, { status: 404 }),
  );
  assert.deepEqual(await listPublicServices("unknown-business"), {
    status: "not-found",
  });
});

test("only a successful empty response is an empty catalog", async (t) => {
  t.mock.method(globalThis, "fetch", async () => Response.json({ items: [] }));
  assert.deepEqual(await listPublicServices("demo-barber"), {
    status: "found",
    items: [],
  });
});
