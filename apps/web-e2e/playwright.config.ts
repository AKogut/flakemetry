import { defineConfig, devices, type Project, type ReporterDescription } from '@playwright/test'

import { OWNER } from './support/seeded'

const baseURL = process.env.E2E_BASE_URL ?? 'http://localhost:3000'
const recordsForFlakemetry = Boolean(process.env.FLAKEMETRY_OUTPUT_FILE)

const reporters: ReporterDescription[] = [
  ['list'],
  ...(process.env.CI ? [['github'] as ReporterDescription] : []),
  ['html', { open: 'never' }],
  ...(recordsForFlakemetry ? [['@flakemetry/playwright-reporter'] as ReporterDescription] : []),
]

const BROWSERS: Record<string, Project> = {
  chromium: { use: { ...devices['Desktop Chrome'] } },
  webkit: {
    use: { ...devices['Desktop Safari'] },
    testMatch: [
      'tests/signing-in.spec.ts',
      'tests/flaky-board.spec.ts',
      'tests/trace.spec.ts',
      'tests/policy.spec.ts',
      'tests/run.spec.ts',
    ],
  },
}

const projects = (process.env.E2E_BROWSERS?.split(',') ?? Object.keys(BROWSERS)).map((name) => {
  const browser = BROWSERS[name.trim()]
  if (!browser) {
    throw new Error(
      `E2E_BROWSERS names "${name}"; choose from ${Object.keys(BROWSERS).join(', ')}.`,
    )
  }
  return { name: name.trim(), ...browser }
})

export default defineConfig({
  testDir: '.',
  testMatch: 'tests/**/*.spec.ts',
  globalSetup: './global-setup.ts',
  fullyParallel: true,
  forbidOnly: Boolean(process.env.CI),
  retries: 0,
  reporter: reporters,
  use: {
    baseURL,
    storageState: OWNER.storageState,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  projects,
  webServer: {
    command: 'pnpm --filter @flakemetry/web start',
    url: `${baseURL}/health`,
    reuseExistingServer: !process.env.CI,
    timeout: 120_000,
    env: {
      PORT: new URL(baseURL).port || '3000',
      AUTH_SECRET: process.env.AUTH_SECRET ?? 'only-for-the-browser-tests',
      AUTH_TRUST_HOST: 'true',
    },
  },
})
