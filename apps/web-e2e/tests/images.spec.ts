import type { Locator } from '@playwright/test'

import { API_URL, PUBLIC_DASHBOARD_URL, PUBLIC_STORE_URL } from '../support/addresses'
import { expect, test } from '../support/fixtures'
import { SCREENSHOT } from '../support/object-store'

const loadedWidth = (image: Locator): Promise<number> =>
  image.evaluate((element: HTMLImageElement) =>
    element.complete ? element.naturalWidth : Promise.reject(new Error('still loading')),
  )

const expectLoaded = async (image: Locator): Promise<void> => {
  await expect(image).toHaveJSProperty('complete', true)
  expect(await loadedWidth(image)).toBeGreaterThan(0)
}

test('a screenshot of a failed test loads from the store', async ({ page, seeded }) => {
  await page.goto(seeded.trace.path)

  const screenshot = page.getByRole('img', { name: SCREENSHOT.name })
  await expect(screenshot).toHaveAttribute('src', new RegExp(`^${PUBLIC_STORE_URL}/`))
  await expectLoaded(screenshot)
  expect(await loadedWidth(screenshot)).toBe(SCREENSHOT.width)
})

test('every badge preview loads from the api', async ({ page, seeded }) => {
  await page.goto(`${seeded.project}/settings/badges`)

  const badges = page.getByRole('main').getByRole('img')
  await expect(badges).toHaveCount(4)
  for (const badge of await badges.all()) {
    await expect(badge).toHaveAttribute('src', new RegExp(`^${API_URL}/badge/`))
    await expectLoaded(badge)
  }
})

test('the markdown of a badge links to the dashboard', async ({ page, seeded }) => {
  await page.goto(`${seeded.project}/settings/badges`)

  const snippets = page.getByText(/^\[!\[/)
  await expect(snippets).toHaveCount(4)
  for (const snippet of await snippets.all()) {
    await expect(snippet).toContainText(`](${PUBLIC_DASHBOARD_URL}${seeded.project}/flaky)`)
  }
})
