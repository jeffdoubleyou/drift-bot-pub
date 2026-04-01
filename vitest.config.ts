import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    globals: true,
    environment: 'node',
    include: ['tests/**/*.test.ts'],
    exclude: ['tests/trade.test.ts'], // Exclude real trading tests from default run
    testTimeout: 60000,
    hookTimeout: 60000,
  },
});

