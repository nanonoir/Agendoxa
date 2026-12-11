import { defineConfig } from 'vitest/config';

export default defineConfig({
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
    include: ['**/*.e2e-spec.ts'],
  },
});
