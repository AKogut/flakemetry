import { defineConfig, devices } from '@playwright/test'

export default defineConfig({
  testDir: './playwright',
  outputDir: '../test-results/html-report',
  retries: 2,
  workers: 3,
  fullyParallel: true,
  use: { ...devices['Desktop Chrome'], screenshot: 'only-on-failure', trace: 'on-first-retry' },
  expect: { timeout: 500 },
})
