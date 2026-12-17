import { defineConfig } from '@playwright/test'

export default defineConfig({
  testDir: './playwright',
  outputDir: '../test-results/verdicts',
  retries: 1,
})
