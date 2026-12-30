import type { Page } from '@playwright/test'

import { expectNoBlockingViolations } from '../support/accessibility'
import { expect, test } from '../support/fixtures'
import type { Seeded } from '../support/seeded'
import { FAILING_REQUEST } from '../support/trace'

interface AuditedPage {
  name: string
  path: (seeded: Seeded) => string
  heading: string | RegExp
  prepare?: (page: Page) => Promise<void>
}

const PAGES: AuditedPage[] = [
  { name: 'projects', path: () => '/projects', heading: 'Projects' },
  { name: 'overview', path: (seeded) => seeded.project, heading: 'Overview' },
  { name: 'runs', path: (seeded) => `${seeded.project}/runs`, heading: 'Runs' },
  {
    name: 'run rescued by retries',
    path: (seeded) => seeded.runs.rescued.path,
    heading: /^Run [0-9a-f]{7}$/,
  },
  { name: 'failed run', path: (seeded) => seeded.trace.runPath, heading: /^Run [0-9a-f]{7}$/ },
  {
    name: 'run where most of the suite failed',
    path: (seeded) => seeded.runs.mass.path,
    heading: /^Run [0-9a-f]{7}$/,
  },
  {
    name: 'run with a partial outage',
    path: (seeded) => seeded.runs.outage.path,
    heading: /^Run [0-9a-f]{7}$/,
  },
  {
    name: 'run where no test ran',
    path: (seeded) => seeded.runs.empty.path,
    heading: /^Run [0-9a-f]{7}$/,
  },
  {
    name: 'run of 5,000 tests with its passed tests open',
    path: (seeded) => seeded.runs.large.path,
    heading: /^Run [0-9a-f]{7}$/,
    prepare: async (page) => {
      const passed = page.getByRole('region', { name: /^Passed/ })
      await passed.locator('summary').click()
      await expect(passed.getByText(/^Showing the first/)).toBeVisible()
    },
  },
  { name: 'flaky board', path: (seeded) => `${seeded.project}/flaky`, heading: 'Flaky board' },
  {
    name: 'quarantined test',
    path: (seeded) => seeded.tests.quarantined.path,
    heading: 'logs in with valid credentials',
  },
  {
    name: 'test with a root-cause analysis',
    path: (seeded) => seeded.tests.regression.path,
    heading: 'creates an order via api',
  },
  {
    name: 'trace with a span open',
    path: (seeded) => seeded.trace.path,
    heading: 'Trace',
    prepare: async (page) => {
      await page.getByRole('button', { name: FAILING_REQUEST.name }).click()
      await expect(page.getByRole('button', { name: 'Close span details' })).toBeVisible()
    },
  },
  {
    name: 'search with results',
    path: (seeded) => seeded.project,
    heading: 'Overview',
    prepare: async (page) => {
      await page.getByRole('button', { name: 'Search' }).click()
      await page.getByRole('combobox').fill('e')
      await expect(page.getByRole('group', { name: 'Tests' })).toBeVisible()
    },
  },
  {
    name: 'trace with shared setup',
    path: (seeded) => seeded.browserTrace.path,
    heading: 'Trace',
  },
  {
    name: 'suite health',
    path: (seeded) => `${seeded.project}/suite-health`,
    heading: 'Suite health',
  },
  { name: 'test health', path: (seeded) => `${seeded.project}/health`, heading: 'Test health' },
  { name: 'cost', path: (seeded) => `${seeded.project}/cost`, heading: 'Cost of flakiness' },
  { name: 'policy', path: (seeded) => `${seeded.project}/settings/policy`, heading: 'Policy' },
  {
    name: 'ingest tokens',
    path: (seeded) => `${seeded.project}/settings/tokens`,
    heading: 'Ingest tokens',
  },
  {
    name: 'notifications',
    path: (seeded) => `${seeded.project}/settings/notifications`,
    heading: 'Notifications',
  },
  { name: 'badges', path: (seeded) => `${seeded.project}/settings/badges`, heading: 'Badges' },
  { name: 'members', path: (seeded) => `${seeded.project}/settings/members`, heading: 'Members' },
  { name: 'teams', path: (seeded) => `${seeded.project}/settings/teams`, heading: 'Teams' },
  { name: 'data', path: (seeded) => `${seeded.project}/settings/data`, heading: 'Data' },
  { name: 'audit log', path: (seeded) => `${seeded.project}/settings/audit`, heading: 'Audit log' },
]

for (const colorScheme of ['light', 'dark'] as const) {
  test.describe(`in the ${colorScheme} theme`, () => {
    test.use({ colorScheme })

    for (const audited of PAGES) {
      test(`the ${audited.name} page has no serious or critical accessibility violations`, async ({
        page,
        seeded,
      }) => {
        await page.goto(audited.path(seeded))
        await expect(page.getByRole('heading', { level: 1, name: audited.heading })).toBeVisible()
        await audited.prepare?.(page)

        await expectNoBlockingViolations(page, audited.name)
      })
    }
  })
}

test.describe('signed out', () => {
  test.use({ storageState: { cookies: [], origins: [] } })

  test('the sign-in page has no serious or critical accessibility violations', async ({ page }) => {
    await page.goto('/sign-in')
    await expect(page.getByRole('button', { name: 'Continue with GitHub' })).toBeVisible()

    await expectNoBlockingViolations(page, 'sign in')
  })
})
