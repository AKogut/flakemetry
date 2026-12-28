import { expect, test } from '../support/fixtures'
import type { Seeded } from '../support/seeded'

const PHONE = { width: 390, height: 844 }

test.use({ viewport: PHONE, isMobile: true, hasTouch: true })

const PAGES: { name: string; path: (seeded: Seeded) => string }[] = [
  { name: 'overview', path: (seeded) => seeded.project },
  { name: 'runs', path: (seeded) => `${seeded.project}/runs` },
  { name: 'run rescued by retries', path: (seeded) => seeded.runs.rescued.path },
  { name: 'run with a partial outage', path: (seeded) => seeded.runs.outage.path },
  { name: 'run of 5,000 tests', path: (seeded) => seeded.runs.large.path },
  { name: 'flaky board', path: (seeded) => `${seeded.project}/flaky` },
  { name: 'quarantined test', path: (seeded) => seeded.tests.quarantined.path },
  { name: 'test with a root-cause analysis', path: (seeded) => seeded.tests.regression.path },
  { name: 'test with a full history', path: (seeded) => seeded.added.full.path },
  { name: 'trace', path: (seeded) => seeded.trace.path },
  { name: 'trace with shared setup', path: (seeded) => seeded.browserTrace.path },
  { name: 'suite health', path: (seeded) => `${seeded.project}/suite-health` },
  { name: 'cost', path: (seeded) => `${seeded.project}/cost` },
  { name: 'policy', path: (seeded) => `${seeded.project}/settings/policy` },
]

for (const { name, path } of PAGES) {
  test(`the ${name} page fits a phone without scrolling sideways`, async ({ page, seeded }) => {
    await page.goto(path(seeded))
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible()

    await expect
      .poll(() => page.evaluate(() => document.documentElement.scrollWidth))
      .toBeLessThanOrEqual(PHONE.width)
  })
}

test('on a phone the sidebar becomes a bar above the page', async ({ page, seeded }) => {
  await page.goto(`${seeded.project}/flaky`)
  const bar = page.getByRole('complementary')
  const main = page.getByRole('main')
  await expect(main).toBeVisible()

  const barBox = await bar.boundingBox()
  const mainBox = await main.boundingBox()
  expect(barBox?.width).toBeLessThanOrEqual(PHONE.width)
  expect((barBox?.y ?? 0) + (barBox?.height ?? 0)).toBeLessThanOrEqual(mainBox?.y ?? 0)
  await expect(bar.getByRole('link', { name: 'Flaky board' })).toBeVisible()
})
