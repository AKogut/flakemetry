import { defineConfig, devices, type Project, type ReporterDescription } from '@playwright/test'

import {
  API_URL,
  DASHBOARD_URL,
  PUBLIC_DASHBOARD_URL,
  PUBLIC_STORE_URL,
  STORE_URL,
} from './support/addresses'
import { OWNER } from './support/seeded'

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
      'tests/images.spec.ts',
      'tests/menu.spec.ts',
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
    baseURL: DASHBOARD_URL,
    storageState: OWNER.storageState,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  projects,
  webServer: [
    {
      command: 'pnpm --filter @flakemetry/api start',
      url: `${API_URL}/health`,
      reuseExistingServer: !process.env.CI,
      timeout: 120_000,
      env: { PORT: new URL(API_URL).port },
    },
    {
      command: 'pnpm --filter @flakemetry/web start',
      url: `${DASHBOARD_URL}/health`,
      reuseExistingServer: !process.env.CI,
      timeout: 120_000,
      env: {
        PORT: new URL(DASHBOARD_URL).port || '3000',
        AUTH_SECRET: process.env.AUTH_SECRET ?? 'only-for-the-browser-tests',
        AUTH_TRUST_HOST: 'true',
        FLAKEMETRY_DASHBOARD_URL: `${PUBLIC_DASHBOARD_URL}/`,
        FLAKEMETRY_PUBLIC_API_URL: `${API_URL}/`,
        FLAKEMETRY_S3_BUCKET: 'flakemetry-artifacts',
        FLAKEMETRY_S3_ENDPOINT: STORE_URL,
        FLAKEMETRY_S3_PUBLIC_ENDPOINT: `${PUBLIC_STORE_URL}/`,
        FLAKEMETRY_S3_ACCESS_KEY_ID: 'only-for-the-browser-tests',
        FLAKEMETRY_S3_SECRET_ACCESS_KEY: 'only-for-the-browser-tests',
        FLAKEMETRY_TRACKER_RECOVERY_DAYS: '9',
        FLAKEMETRY_ARTIFACT_RETENTION_DAYS: '30',
      },
    },
  ],
})
