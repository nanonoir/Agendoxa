import { resolve } from "node:path";
import type { NextConfig } from "next";
import { PHASE_DEVELOPMENT_SERVER } from "next/constants";

const defaultApiBaseUrl = "http://localhost:3001";

// Production images (infra/production/Dockerfile) set NEXT_STANDALONE=true to
// emit a self-contained server traced from the monorepo root, so workspace
// packages are included. Local builds keep the default output.
const standaloneOutput: NextConfig =
  process.env.NEXT_STANDALONE === "true"
    ? {
        output: "standalone",
        // `next build` runs from apps/web (Turbo/pnpm filter).
        outputFileTracingRoot: resolve(process.cwd(), "../.."),
      }
    : {};

function resolveApiBaseUrl(): string {
  return (process.env.API_BASE_URL ?? defaultApiBaseUrl).replace(/\/+$/, "");
}

export default function createNextConfig(phase: string): NextConfig {
  const isDevServer = phase === PHASE_DEVELOPMENT_SERVER;

  return {
    ...standaloneOutput,
    // Keep `next dev` from writing apps/web/AGENTS.md; the root AGENTS.md
    // already points agents to the version-matched Next.js docs.
    agentRules: false,
    // Dev-only indicator. Its default bottom-left corner covers the first
    // item of the CRM mobile bottom bar; top-left only overlaps the static
    // brand mark.
    devIndicators: { position: "top-left" },
    turbopack: {
      rules: {
        "globals.css": {
          loaders: ["@tailwindcss/turbopack"],
          as: "*.css",
        },
      },
    },
    // Same-origin /api proxy in local development (roadmap G-6). Staging and
    // production route /api through the edge proxy (OPS-01).
    ...(isDevServer
      ? {
          async rewrites() {
            const apiBaseUrl = resolveApiBaseUrl();
            return [
              {
                source: "/api/:path*",
                destination: `${apiBaseUrl}/api/:path*`,
              },
            ];
          },
        }
      : {}),
    // Personalized CRM and access routes must never be cached by proxies
    // (ADR-0001 / API-DM-06). Public /businesses/* stays unaffected.
    async headers() {
      const noStore = [{ key: "Cache-Control", value: "no-store" }];
      return [
        { source: "/login", headers: noStore },
        { source: "/select-business", headers: noStore },
        { source: "/crm/:path*", headers: noStore },
      ];
    },
  };
}
