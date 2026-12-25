import { defineConfig } from 'vitest/config';

export default defineConfig({
  // (Many of them lay out every scene of the app: some seconds each on a slow machine.)
  test: { include: ['tests/unit/**/*.test.ts'], testTimeout: 20000 },
});
