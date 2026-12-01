export const RUNS_ORG = { name: 'Acme Labs', slug: 'acme-labs' }

export const RUNS_PROJECT = { name: 'Acme Mobile', slug: 'mobile', repository: 'acme/mobile' }

export const LARGE_RUN = { tests: 5000, failing: 120, shown: 100 }

export const OUTAGE = {
  tests: 20,
  sharedError: 'AssertionError: expected 500 to be 200 // Object.is equality',
  ownError: 'TypeError: Cannot read properties of undefined (reading "total")',
  shared: 5,
}

export const MASS = { tests: 8, failing: 6, error: 'Could not start a session for the device' }

export const RESCUED = {
  passed: 61,
  flaky: ['logs in with valid credentials', 'logs out and clears the session'],
  skipped: 'shows a loading indicator during login',
  error: 'Failed to enter the expected text into "login-email-input"',
}

export const LARGE_CI_RUN = '7000000001'

export type RunKind = 'rescued' | 'mass' | 'outage' | 'empty' | 'large'

export interface SeededRun {
  path: string
  sha: string
}
