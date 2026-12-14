import { defineConfig } from 'vitest/config'

// End-to-end tests: run the built CLI (dist/cli.js) as a real process with a scripted model
export default defineConfig({
  test: { include: ['tests/e2e/**/*.test.ts'], testTimeout: 30_000 },
})
