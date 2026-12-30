import type { Page } from '@playwright/test'

import { expect, test } from '../support/fixtures'

const backgroundOf = (page: Page) =>
  page.evaluate(() => getComputedStyle(document.body).backgroundColor)

const LIGHT = 'rgb(242, 244, 247)'
const DARK = 'rgb(13, 17, 23)'

for (const [colorScheme, background] of [
  ['light', LIGHT],
  ['dark', DARK],
] as const) {
  test.describe(`on a ${colorScheme} system`, () => {
    test.use({ colorScheme })

    test(`the dashboard is ${colorScheme} until a theme is chosen`, async ({ page, seeded }) => {
      await page.goto(`${seeded.project}/runs`)
      expect(await backgroundOf(page)).toBe(background)
    })
  })
}

test('a chosen theme applies at once, stays on the next page and can be given back', async ({
  page,
  seeded,
}) => {
  await page.goto(`${seeded.project}/runs`)
  const themes = page.getByRole('group', { name: 'Theme' })

  await themes.getByRole('button', { name: 'Dark' }).click()
  expect(await backgroundOf(page)).toBe(DARK)

  await page.goto(`${seeded.project}/suite-health`)
  expect(await backgroundOf(page)).toBe(DARK)
  await expect(themes.getByRole('button', { name: 'Dark' })).toHaveAttribute('aria-pressed', 'true')

  await themes.getByRole('button', { name: 'System' }).click()
  expect(await backgroundOf(page)).toBe(LIGHT)
  await page.reload()
  expect(await backgroundOf(page)).toBe(LIGHT)
})

test('a click in the menu changes the page without loading the document again', async ({
  page,
  seeded,
}) => {
  await page.goto(`${seeded.project}/runs`)
  await page.evaluate(() => Object.assign(window, { sameDocument: true }))

  await page.getByRole('navigation').getByRole('link', { name: 'Cost' }).click()

  await expect(page.getByRole('heading', { level: 1, name: 'Cost of flakiness' })).toBeVisible()
  expect(await page.evaluate(() => 'sameDocument' in window)).toBe(true)
})

test('the keyboard reads the values of a chart', async ({ page, seeded }) => {
  await page.goto(`${seeded.project}/suite-health`)
  const chart = page.getByRole('group', { name: 'pass rate per day' })
  const columns = chart.getByRole('img')
  const count = await columns.count()
  expect(count).toBeGreaterThan(2)

  await columns.last().focus()
  await page.keyboard.press('ArrowLeft')
  await expect(columns.nth(count - 2)).toBeFocused()
  await expect(columns.nth(count - 2).locator('.readout')).toBeVisible()
  await expect(columns.nth(count - 2)).toHaveAccessibleName(/^(\d|>|<|No data).*, \w{3} \d+$/)
  await expect(chart.locator(':scope > .readout')).toBeHidden()

  await page.keyboard.press('Home')
  await expect(columns.first()).toBeFocused()
})

test('the first stop of the keyboard skips the menu', async ({ page, seeded }) => {
  await page.goto(`${seeded.project}/runs`)
  await page.keyboard.press('Tab')
  await expect(page.getByRole('link', { name: 'Skip to the page' })).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(page.getByRole('main')).toBeFocused()
})
