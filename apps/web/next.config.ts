import type { NextConfig } from "next";
import { PHASE_DEVELOPMENT_SERVER } from "next/constants";

const defaultApiBaseUrl = "http://localhost:3001";

function resolveApiBaseUrl(): string {
  return (process.env.API_BASE_URL ?? defaultApiBaseUrl).replace(/\/+$/, "");
}

export default function createNextConfig(phase: string): NextConfig {
  const isDevServer = phase === PHASE_DEVELOPMENT_SERVER;

  return {
    // Keep `next dev` from writing apps/web/AGENTS.md; the root AGENTS.md
    // already points agents to the version-matched Next.js docs.
    agentRules: false,
    turbopack: {
      rules: {
        "*.css": {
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
