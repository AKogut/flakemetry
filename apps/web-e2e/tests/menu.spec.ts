import type { Page } from '@playwright/test'

import { expect, test } from '../support/fixtures'
import type { Seeded } from '../support/seeded'

const menuOf = (page: Page) => page.getByRole('navigation')

const marked = (page: Page) => menuOf(page).locator('a[aria-current]')

const PAGES: { link: string; path: string }[] = [
  { link: 'Runs', path: 'runs' },
  { link: 'Flaky board', path: 'flaky' },
  { link: 'Suite health', path: 'suite-health' },
  { link: 'Test health', path: 'health' },
  { link: 'Cost', path: 'cost' },
  { link: 'Policy', path: 'settings/policy' },
  { link: 'Ingest tokens', path: 'settings/tokens' },
  { link: 'Audit log', path: 'settings/audit' },
]

const PAGES_BELOW: { name: string; path: (seeded: Seeded) => string; link: string }[] = [
  { name: 'a run', path: (seeded) => seeded.trace.runPath, link: 'Runs' },
  { name: 'a test', path: (seeded) => seeded.tests.flaky.path, link: 'Flaky board' },
  { name: 'a trace', path: (seeded) => seeded.trace.path, link: 'Flaky board' },
]

for (const { link, path } of PAGES) {
  test(`the menu marks ${link} as the open page`, async ({ page, seeded }) => {
    await page.goto(`${seeded.project}/${path}`)

    await expect(marked(page)).toHaveText([link])
    await expect(marked(page)).toHaveAttribute('aria-current', 'page')
  })
}

for (const { name, path, link } of PAGES_BELOW) {
  test(`the menu marks ${link} on the page of ${name}`, async ({ page, seeded }) => {
    await page.goto(path(seeded))

    await expect(marked(page)).toHaveText([link])
    await expect(marked(page)).toHaveAttribute('aria-current', 'true')
  })
}

test('the menu names the settings the guides send people to', async ({ page, seeded }) => {
  await page.goto(`${seeded.project}/runs`)

  const settings = menuOf(page).getByRole('group', { name: 'Settings' })
  await expect(settings.getByText('Settings', { exact: true })).toBeVisible()
  await expect(settings.getByRole('link')).toHaveText([
    'Policy',
    'Ingest tokens',
    'Notifications',
    'Badges',
    'Members',
    'Teams',
    'Data',
    'Audit log',
  ])
})

test('the usage page has a way back to the projects', async ({ page }) => {
  await page.goto('/usage')
  await page.getByRole('main').getByRole('link', { name: 'Projects' }).click()

  await expect(page.getByRole('heading', { level: 1, name: 'Projects' })).toBeVisible()
})

test('the marked page looks different from the others', async ({ page, seeded }) => {
  await page.goto(`${seeded.project}/flaky`)
  const look = (name: string) =>
    menuOf(page)
      .getByRole('link', { name, exact: true })
      .evaluate((link) => {
        const { backgroundColor, fontWeight } = getComputedStyle(link)
        return { backgroundColor, fontWeight }
      })

  const open = await look('Flaky board')
  const other = await look('Runs')
  expect(open.backgroundColor).not.toBe(other.backgroundColor)
  expect(open.fontWeight).not.toBe(other.fontWeight)
})

test.describe('without scripts', () => {
  test.use({ javaScriptEnabled: false })

  test('the menu still marks the open page', async ({ page, seeded }) => {
    await page.goto(`${seeded.project}/suite-health`)

    await expect(marked(page)).toHaveText(['Suite health'])
    await expect(marked(page)).toHaveAttribute('aria-current', 'page')
  })
})

test.describe('on a phone', () => {
  test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true })

  test.describe('without scripts', () => {
    test.use({ javaScriptEnabled: false })

    test('the open page is in view in the menu', async ({ page, seeded, browserName }) => {
      test.skip(browserName !== 'chromium', 'Only Chromium scrolls to it from the stylesheet.')
      await page.goto(`${seeded.project}/cost`)

      await expect(marked(page)).toHaveText(['Cost'])
      await expect(marked(page)).toBeInViewport({ ratio: 0.95 })
    })
  })

  test('the open page is in view in the menu that scrolls sideways', async ({ page, seeded }) => {
    await page.goto(`${seeded.project}/settings/audit`)

    await expect(marked(page)).toHaveText(['Audit log'])
    await expect(marked(page)).toBeInViewport({ ratio: 0.95 })
    expect(await page.evaluate(() => window.scrollY)).toBe(0)
  })
})
