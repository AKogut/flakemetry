import type { Locator } from '@playwright/test'

import { expect, test } from '../support/fixtures'
import { FULL_HISTORY } from '../support/seeded'

const boxOf = async (locator: Locator) => {
  const box = await locator.boundingBox()
  if (!box) throw new Error('The element is not on the page.')
  return box
}

const ANALYSIS = {
  summary: 'Orders API rejects the payload the test sends since the last five runs',
  likelyCause: 'The orders service now returns 422 for order creation',
  error: 'apiRequestContext.post: 422 Unprocessable Entity',
}

test('a flaky test explains its score with reason codes', async ({ page, seeded }) => {
  await page.goto(seeded.tests.quarantined.path)

  await expect(page.getByRole('heading', { level: 1 })).toHaveText(seeded.tests.quarantined.title)
  await expect(page.getByRole('main').getByText('quarantined', { exact: true })).toBeVisible()
  const reasons = page.getByRole('list').filter({ hasText: 'PASS_ON_RERUN' })
  await expect(reasons.getByRole('listitem')).toHaveText([
    /^PASS_ON_RERUN/,
    /^HIGH_FLIP_RATE/,
    /^FAILS_IN_ISOLATION/,
  ])
})

test('a flaky test shows its history, retries included', async ({ page, seeded }) => {
  await page.goto(seeded.tests.quarantined.path)

  const strip = page.getByRole('group', { name: /^Last \d+ executions, oldest first$/ })
  await expect(strip.getByRole('link', { name: /^failed, / }).first()).toBeVisible()
  await expect(
    strip.getByRole('link', { name: /^passed on a retry, .*attempt #2/ }),
  ).not.toHaveCount(0)
  const executions = page.getByRole('table')
  await expect(executions.getByRole('cell', { name: 'flaky', exact: true }).first()).toBeVisible()
  await expect(executions.getByRole('cell', { name: 'fail', exact: true }).first()).toBeVisible()
  await expect(executions.getByRole('cell', { name: '#2', exact: true }).first()).toBeVisible()
})

test('a test that ran once draws one cell as wide as each cell of a full history', async ({
  page,
  seeded,
}) => {
  await page.goto(seeded.added.full.path)
  const full = page.getByRole('group', {
    name: `Last ${FULL_HISTORY} executions, oldest first`,
    exact: true,
  })
  await expect(full.getByRole('link')).toHaveCount(FULL_HISTORY)
  const fullStrip = await boxOf(full)
  const oldest = await boxOf(full.getByRole('link').first())
  const newest = await boxOf(full.getByRole('link').last())

  await page.goto(seeded.added.once.path)
  const once = page.getByRole('group', { name: 'Last execution', exact: true })
  await expect(once.getByRole('link')).toHaveCount(1)
  const onceStrip = await boxOf(once)
  const only = await boxOf(once.getByRole('link'))

  expect(onceStrip.width).toBeCloseTo(fullStrip.width, 1)
  expect(only.width).toBeCloseTo(oldest.width, 0)
  expect(only.width).toBeLessThan(onceStrip.width / 20)
  expect(only.x + only.width).toBeCloseTo(onceStrip.x + onceStrip.width, 0)
  expect(oldest.x).toBeCloseTo(fullStrip.x, 0)
  expect(newest.x + newest.width).toBeCloseTo(fullStrip.x + fullStrip.width, 0)
})

test('a try of the history opens its own error, by keyboard too', async ({ page, seeded }) => {
  await page.goto(seeded.tests.quarantined.path)
  await page.evaluate(() => Object.assign(window, { sameDocument: true }))
  const strip = page.getByRole('group', { name: /^Last \d+ executions, oldest first$/ })
  const chosen = strip.locator('[aria-current="true"]')
  const failure = page.getByRole('region', { name: 'Failure', exact: true })
  await expect(failure).toBeVisible()
  await expect(chosen).toHaveAccessibleName(/^failed, /)

  const steps = page.getByRole('navigation', { name: 'Failures of this test' })
  const [place, total] = ((await steps.getByText(/^\d+ of \d+$/).textContent()) ?? '').split(' of ')
  expect(place).toBe(total)
  await steps.getByRole('link', { name: 'Earlier' }).click()
  await expect(page).toHaveURL(/\?execution=[0-9a-f-]{36}$/)
  await expect(steps.getByText(`${Number(total) - 1} of ${total}`)).toBeVisible()
  await expect(page.locator('tr[aria-current="true"]').getByRole('cell').first()).toHaveText('fail')

  await strip
    .getByRole('link', { name: /^passed, / })
    .last()
    .focus()
  await page.keyboard.press('Enter')
  await expect(page.getByRole('region', { name: 'This try passed' })).toBeVisible()
  await expect(failure).toHaveCount(0)
  await expect(chosen).toHaveAccessibleName(/^passed, /)
  expect(await page.evaluate(() => 'sameDocument' in window)).toBe(true)
})

test('the errors of a test are counted, and each opens its latest failure', async ({
  page,
  seeded,
}) => {
  await page.goto(seeded.tests.regression.path)
  const errors = page.getByRole('region', { name: /^(One error|\d+ different errors)$/ })

  await expect(errors.getByRole('listitem').first()).toContainText(/(\d+ times|once), last on /)
  await errors.getByRole('listitem').last().getByRole('link').click()

  await expect(page).toHaveURL(/\?execution=/)
  await expect(page.locator('tr[aria-current="true"]').getByRole('cell').first()).toHaveText('fail')
})

test('a regression shows the root-cause analysis of its latest failure', async ({
  page,
  seeded,
}) => {
  await page.goto(seeded.tests.regression.path)

  await expect(page.getByText('Root cause analysis')).toBeVisible()
  await expect(page.getByText(ANALYSIS.summary)).toBeVisible()
  await expect(page.getByText(ANALYSIS.likelyCause)).toBeVisible()
  await expect(page.getByText(ANALYSIS.error).filter({ visible: true }).first()).toBeVisible()
  await expect(page.getByRole('button', { name: 'Helpful', exact: true })).toBeVisible()
})

test('an older failure of the regression shows the analysis written for the latest one', async ({
  page,
  seeded,
}) => {
  await page.goto(seeded.tests.regression.path)
  await expect(page.getByText(ANALYSIS.summary)).toBeVisible()
  await expect(page.getByText(/^Written for /)).toHaveCount(0)
  await expect(page.getByRole('link', { name: 'Inspect' })).toHaveCount(0)

  await page.getByRole('link', { name: 'View RCA' }).nth(1).click()

  await expect(page).toHaveURL(/\?execution=/)
  await expect(page.getByRole('region', { name: 'Failure', exact: true })).toBeVisible()
  await expect(page.getByText(ANALYSIS.error).filter({ visible: true }).first()).toBeVisible()
  await expect(page.getByText('Root cause analysis')).toBeVisible()
  await expect(page.getByText(ANALYSIS.summary)).toBeVisible()
  const note = page.getByText(/^Written for a later failure with the same error, on /)
  await expect(note).toBeVisible()

  await note.getByRole('link').click()

  await expect(page.getByText(ANALYSIS.summary)).toBeVisible()
  await expect(page.getByText(/^Written for /)).toHaveCount(0)
})
