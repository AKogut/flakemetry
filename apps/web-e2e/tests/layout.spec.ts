import type { Locator, Page } from '@playwright/test'

import { expect, test } from '../support/fixtures'

const boxOf = async (locator: Locator) => {
  const box = await locator.boundingBox()
  if (!box) throw new Error('The element is not on the page.')
  return box
}

const gapsBetweenCards = (page: Page) =>
  page.getByRole('main').evaluate((main) => {
    const blocks = [...main.querySelectorAll(':scope > .card, :scope > .trend-grid')]
    return blocks.slice(1).map((block, index) => {
      const above = blocks[index]?.getBoundingClientRect().bottom ?? 0
      return block.getBoundingClientRect().top - above
    })
  })

const PHONE = { width: 390, height: 844 }

test('the cards of test health do not touch each other', async ({ page, seeded }) => {
  await page.goto(`${seeded.project}/health`)
  await expect(page.getByText('Flakiness per week')).toBeVisible()

  for (const viewport of [{ width: 1280, height: 900 }, PHONE]) {
    await page.setViewportSize(viewport)
    const gaps = await gapsBetweenCards(page)
    expect(gaps.length).toBeGreaterThan(1)
    expect(Math.min(...gaps), `${viewport.width} pixels wide`).toBeGreaterThanOrEqual(14)
  }
})

test('the triangle of the passed tests is on the line of their heading', async ({
  page,
  seeded,
}) => {
  await page.goto(seeded.runs.rescued.path)
  const passed = page.getByRole('region', { name: /^Passed/ })

  for (const viewport of [{ width: 1280, height: 900 }, PHONE]) {
    await page.setViewportSize(viewport)
    const summary = await boxOf(passed.locator('summary'))
    const heading = await boxOf(passed.getByRole('heading', { name: 'Passed' }))
    expect(summary.height, `${viewport.width} pixels wide`).toBeLessThan(heading.height * 1.6)
    expect(heading.x).toBeGreaterThan(summary.x + 5)
  }
})

test('cost switches its window with the same tabs as suite health and test health', async ({
  page,
  seeded,
}) => {
  const tabs = async (path: string) => {
    await page.goto(`${seeded.project}/${path}`)
    const look = (tab: Element) => {
      const { backgroundColor, borderRadius, color, fontSize, padding } = getComputedStyle(tab)
      return { backgroundColor, borderRadius, color, fontSize, padding }
    }
    return {
      open: await page.getByRole('link', { name: '30d' }).evaluate(look),
      markedAs: await page.getByRole('link', { name: '30d' }).getAttribute('aria-current'),
    }
  }

  const cost = await tabs('cost?days=30')
  expect(cost.markedAs).toBe('page')
  expect(await tabs('suite-health?days=30')).toEqual(cost)
  expect(await tabs('health?days=30')).toEqual(cost)
})

test('the pages outside a project keep a margin on a wide screen', async ({ page }) => {
  for (const [path, heading] of [
    ['/projects', 'Projects'],
    ['/usage', 'Usage'],
  ] as const) {
    await page.goto(path)
    const { x, y } = await boxOf(page.getByRole('heading', { level: 1, name: heading }))
    expect(x, path).toBeGreaterThanOrEqual(20)
    expect(y, path).toBeGreaterThanOrEqual(20)
  }
})

test('a checkbox is as large as a checkbox', async ({ page, seeded }) => {
  await page.goto(`${seeded.project}/settings/notifications`)

  for (const checkbox of await page.getByRole('checkbox').all()) {
    expect((await boxOf(checkbox)).width).toBeLessThan(30)
  }
  await expect(page.getByRole('checkbox').first()).toBeVisible()
})

test('the box for the real cause looks like the other fields', async ({ page, seeded }) => {
  await page.goto(seeded.tests.regression.path)
  const look = (field: Element) => {
    const { backgroundColor, borderRadius, color } = getComputedStyle(field)
    return { backgroundColor, borderRadius, color }
  }

  const box = page.getByRole('textbox', { name: /real cause/ })
  const why = page.getByPlaceholder('Why (optional)')
  expect(await box.evaluate(look)).toEqual(await why.evaluate(look))
})
