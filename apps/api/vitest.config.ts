import { defineConfig } from 'vitest/config';

export default defineConfig({
  // Resolves the path aliases declared in tsconfig.json, including the ones
  // added by `nest g library`. Requires Vite 8, which ships this option.
  resolve: { tsconfigPaths: true },
  test: {
    // Automated suites never reach a model provider, whatever the local .env says.
    env: {
      AGENT_PROVIDER: 'fake',
      AGENT_MODEL: 'scripted-v1',
      AGENT_PROFILE: 'direct',
    },
    globals: true,
    root: './',
    include: ['**/*.spec.ts'],
  },
});
