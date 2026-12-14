import { defineConfig } from 'vitest/config'

// Unit tests only; the end-to-end tests of the built CLI run separately (npm run test:e2e).
// Some tests start a real shell, which takes several seconds on a cold Windows runner.
export default defineConfig({
  test: { include: ['src/**/*.test.{ts,tsx}'], testTimeout: process.platform === 'win32' ? 30_000 : 10_000 },
})
