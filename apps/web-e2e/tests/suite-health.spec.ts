import type { Page } from '@playwright/test'

import { expect, test } from '../support/fixtures'

const kpi = (page: Page, label: string) =>
  page
    .locator('.kpi')
    .filter({ has: page.getByText(label, { exact: true }) })
    .locator('.kpi-value')

const countIn = async (page: Page, label: string): Promise<number> =>
  Number((await kpi(page, label).textContent())?.replace(/\D/g, ''))

test('suite health covers the last 14 days unless asked otherwise', async ({ page, seeded }) => {
  await page.goto(`${seeded.project}/suite-health`)

  await expect(page.getByText('Last 14 days.')).toBeVisible()
  await expect(page.getByRole('link', { name: '14d' })).toHaveAttribute('aria-current', 'page')
  await expect(kpi(page, 'Pass rate')).toHaveText(/^\d+%$/)
  await expect(kpi(page, 'Executions')).toHaveText(/^[\d,]+$/)
})

test('a shorter window counts fewer executions', async ({ page, seeded }) => {
  await page.goto(`${seeded.project}/suite-health?days=30`)
  await expect(page.getByRole('link', { name: '30d' })).toHaveAttribute('aria-current', 'page')
  const month = await countIn(page, 'Executions')

  await page.getByRole('link', { name: '7d' }).click()

  await expect(page).toHaveURL(/days=7$/)
  await expect(page.getByText('Last 7 days.')).toBeVisible()
  await expect(page.getByRole('link', { name: '7d' })).toHaveAttribute('aria-current', 'page')
  const week = await countIn(page, 'Executions')
  expect(week).toBeGreaterThan(0)
  expect(week).toBeLessThan(month)
})

test('suite health names the slowest and the most failing tests', async ({ page, seeded }) => {
  await page.goto(`${seeded.project}/suite-health`)

  const slowest = page.locator('.card').filter({ hasText: 'Slowest tests' }).getByRole('link')
  await expect(slowest.first()).toHaveText(seeded.tests.flaky.title)
  const failing = page.locator('.card').filter({ hasText: 'Most failing tests' })
  await expect(failing.getByRole('link', { name: seeded.tests.regression.title })).toBeVisible()
  await expect(failing.getByRole('link', { name: seeded.tests.stable.title })).toHaveCount(0)
})

test('suite health breaks the suite down by its suites', async ({ page, seeded }) => {
  await page.goto(`${seeded.project}/suite-health`)

  const suites = page.getByRole('table').filter({ hasText: 'Fail rate' })
  for (const suite of ['auth', 'checkout', 'api', 'catalog', 'cart', 'profile']) {
    await expect(suites.getByRole('row', { name: new RegExp(`^${suite} `) })).toBeVisible()
  }
})
