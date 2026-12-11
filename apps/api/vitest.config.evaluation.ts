import { defineConfig } from 'vitest/config';

// Live conversational evaluation (AGT-04). Never part of `test`, `test:e2e` or
// `test:integration`: it reaches the Groq Free Tier with fictitious data, so it
// only runs when asked for and AGENT_EVAL_LIVE=groq is set.
export default defineConfig({
  resolve: { tsconfigPaths: true },
  test: {
    include: ['test/**/*.evaluation-spec.ts'],
    fileParallelism: false,
    testTimeout: 2_400_000,
    hookTimeout: 120_000,
  },
});
