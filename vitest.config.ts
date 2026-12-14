import { defineConfig } from 'vitest/config'

// Unit tests only; the end-to-end tests of the built CLI run separately (npm run test:e2e)
export default defineConfig({
  test: { include: ['src/**/*.test.{ts,tsx}'] },
})
