import { expect, test } from '../support/fixtures'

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

  await expect(page.getByRole('img', { name: /^Last \d+ executions, oldest first$/ })).toBeVisible()
  const executions = page.getByRole('table')
  await expect(executions.getByRole('cell', { name: 'flaky', exact: true }).first()).toBeVisible()
  await expect(executions.getByRole('cell', { name: 'fail', exact: true }).first()).toBeVisible()
  await expect(executions.getByRole('cell', { name: '#2', exact: true }).first()).toBeVisible()
})

test('a regression shows the root-cause analysis of its latest failure', async ({
  page,
  seeded,
}) => {
  await page.goto(seeded.tests.regression.path)

  await expect(page.getByText('Root cause analysis')).toBeVisible()
  await expect(page.getByText(ANALYSIS.summary)).toBeVisible()
  await expect(page.getByText(ANALYSIS.likelyCause)).toBeVisible()
  await expect(page.getByText(ANALYSIS.error).first()).toBeVisible()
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
  await expect(page.getByText('Failure', { exact: true })).toBeVisible()
  await expect(page.getByText(ANALYSIS.error).first()).toBeVisible()
  await expect(page.getByText('Root cause analysis')).toBeVisible()
  await expect(page.getByText(ANALYSIS.summary)).toBeVisible()
  const note = page.getByText(/^Written for a later failure with the same error, on /)
  await expect(note).toBeVisible()

  await note.getByRole('link').click()

  await expect(page.getByText(ANALYSIS.summary)).toBeVisible()
  await expect(page.getByText(/^Written for /)).toHaveCount(0)
})
