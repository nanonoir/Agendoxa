import type { NextConfig } from "next";

const nextConfig: NextConfig = {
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
};

export default nextConfig;
