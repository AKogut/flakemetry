import { expect, test } from '../support/fixtures'
import { LARGE_CI_RUN, LARGE_RUN, MASS, OUTAGE, RESCUED, RUNS_PROJECT } from '../support/runs'
import { SEEDED_TITLES } from '../support/seeded'

const SHARED_REASON =
  'Not counted, because many tests failed with the same error in one run and this test passed on that commit in another.'

test('every run on the runs page opens its own page', async ({ page, seeded }) => {
  await page.goto(`${seeded.project}/runs`)
  const rows = page.getByRole('table').getByRole('row')
  const runLinks = page.getByRole('table').getByRole('link', { name: /^[0-9a-f]{7}$/ })

  await expect(runLinks).toHaveCount((await rows.count()) - 1)
  const sha = await runLinks.first().textContent()
  await runLinks.first().click()

  await expect(page).toHaveURL(new RegExp(`${seeded.project}/runs/[0-9a-f-]{36}$`))
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(`Run ${sha}`)
  await page.getByRole('link', { name: '← Runs' }).click()
  await expect(page).toHaveURL(`${seeded.project}/runs`)
})

test('a green run with failed attempts says a retry rescued them', async ({ page, seeded }) => {
  await page.goto(seeded.runs.rescued.path)

  await expect(page.getByText('Passed.', { exact: true })).toBeVisible()
  await expect(page.getByText(/a retry rescued 2 tests after 4 failed attempts/)).toBeVisible()
  const counts = page.getByRole('region', { name: 'What the counts mean' }).getByRole('listitem')
  await expect(counts).toHaveText([
    new RegExp(`^${RESCUED.passed}passedPassed on the first attempt\\.$`),
    /^4failed attemptsAll 4 failed attempts were rescued by a retry\.$/,
    /^2flakyFailed, then passed on a retry\.$/,
    /^1skippedDid not run\.$/,
  ])

  const flaky = page.getByRole('region', { name: /^Flaky/ })
  await expect(flaky.getByRole('link', { name: RESCUED.flaky[0] })).toBeVisible()
  const attempts = flaky.getByRole('list', { name: `Attempts of ${RESCUED.flaky[0]}` })
  await expect(attempts.getByRole('listitem')).toHaveText([
    /^attempt #1failed900ms/,
    /^attempt #2failed900ms/,
    /^attempt #3passed on retry900ms$/,
  ])
  await expect(attempts.getByText(RESCUED.error)).toHaveCount(2)
  await expect(page.getByRole('region', { name: /^Skipped/ })).toContainText(RESCUED.skipped)
  await expect(page.getByRole('heading', { name: 'Failed' })).toHaveCount(0)
})

test('each attempt opens its test with that execution selected', async ({ page, seeded }) => {
  await page.goto(seeded.runs.rescued.path)
  const attempts = page.getByRole('list', { name: `Attempts of ${RESCUED.flaky[0]}` })

  await attempts.getByRole('link', { name: 'attempt #2' }).click()

  await expect(page).toHaveURL(/\/tests\/[0-9a-f-]{36}\?execution=[0-9a-f-]{36}$/)
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(RESCUED.flaky[0] as string)
  const selected = page.locator('tr[aria-current="true"]')
  await expect(selected).toHaveCount(1)
  await expect(selected).toContainText('#2')
  await expect(selected.getByRole('cell').first()).toHaveText('fail')

  await page.goBack()
  await attempts.getByRole('link', { name: 'attempt #3' }).click()
  await expect(page.locator('tr[aria-current="true"]').getByRole('cell').first()).toHaveText(
    'flaky',
  )
})

test('a failed run lists its failure with the start of its error and its trace', async ({
  page,
  seeded,
}) => {
  await page.goto(seeded.trace.runPath)

  await expect(page.getByText('Failed.', { exact: true })).toBeVisible()
  const failed = page.getByRole('region', { name: /^Failed/ })
  const failure = failed.getByRole('listitem').filter({ hasText: SEEDED_TITLES.regression })
  await expect(failure).toContainText('apiRequestContext.post: 422 Unprocessable Entity')

  await failure.getByRole('link', { name: 'Trace' }).click()
  await expect(page).toHaveURL(seeded.trace.path)
  await expect(page.getByRole('heading', { name: 'Trace', level: 1 })).toBeVisible()

  await page.goBack()
  await failure.getByRole('link', { name: SEEDED_TITLES.regression }).click()
  await expect(page).toHaveURL(new RegExp(`\\?execution=${seeded.trace.executionId}$`))
  await expect(page.locator('tr[aria-current="true"]').getByRole('cell').first()).toHaveText('fail')
})

test('a run header names its commit, CI run, shard and duration', async ({ page, seeded }) => {
  await page.goto(seeded.runs.large.path)
  const facts = page.getByRole('definition')

  await expect(page.getByRole('heading', { level: 1 })).toHaveText(
    `Run ${seeded.runs.large.sha.slice(0, 7)}`,
  )
  await expect(page.getByTitle(seeded.runs.large.sha).first()).toBeVisible()
  await expect(page.getByRole('link', { name: `run ${LARGE_CI_RUN}` })).toHaveAttribute(
    'href',
    `https://github.com/${RUNS_PROJECT.repository}/actions/runs/${LARGE_CI_RUN}`,
  )
  await expect(facts.filter({ hasText: '2 of 4' })).toBeVisible()
  await expect(facts.filter({ hasText: '5m 0s' })).toBeVisible()

  await page.goto(seeded.runs.mass.path)
  await expect(page.getByTitle(/^Sum of the test durations/)).toHaveText(/^~\d+s$/)
})

test('a run where most of the suite failed sets its failures aside', async ({ page, seeded }) => {
  await page.goto(seeded.runs.mass.path)

  await expect(
    page.getByText(
      `${MASS.failing} failures not counted, because most of the suite failed in the same run.`,
    ),
  ).toBeVisible()
  await expect(page.getByText('MASS_FAILURES_SET_ASIDE')).toBeVisible()
  const failed = page.getByRole('region', { name: /^Failed/ })
  const cluster = failed.getByRole('group', {
    name: `${MASS.failing} tests failed with the same error`,
  })
  await expect(cluster.getByRole('listitem')).toHaveCount(MASS.failing)
  await expect(failed.getByText(MASS.error)).toHaveCount(1)
})

test('a partial outage marks each failure it set aside, and only those', async ({
  page,
  seeded,
}) => {
  await page.goto(seeded.runs.outage.path)
  const failed = page.getByRole('region', { name: /^Failed/ })
  const cluster = failed.getByRole('group', {
    name: `${OUTAGE.shared} tests failed with the same error`,
  })

  await expect(failed.getByRole('listitem')).toHaveCount(OUTAGE.shared + 1)
  await expect(cluster.getByRole('listitem')).toHaveCount(OUTAGE.shared)
  await expect(cluster).toContainText(SHARED_REASON)
  await expect(failed.getByText(SHARED_REASON)).toHaveCount(1)
  await expect(cluster).not.toContainText(OUTAGE.ownError)
  await expect(
    page.getByText(`${OUTAGE.shared} of these failures are not counted towards a flaky score.`),
  ).toBeVisible()
})

test('a run where no test ran says why', async ({ page, seeded }) => {
  await page.goto(seeded.runs.empty.path)

  await expect(page.getByText('No tests ran.', { exact: true })).toBeVisible()
  await expect(
    page.getByText('The run failed before it reported any test, so the reason is in its CI job'),
  ).toBeVisible()
  await expect(page.getByRole('heading', { level: 2 })).toHaveCount(0)
})

test('a run of 5,000 tests shows the first 100 of each kind and says so', async ({
  page,
  seeded,
}) => {
  await page.goto(seeded.runs.large.path)
  const failed = page.getByRole('region', { name: /^Failed/ })
  const passed = page.getByRole('region', { name: /^Passed/ })
  const passing = LARGE_RUN.tests - LARGE_RUN.failing

  await expect(failed.getByRole('listitem')).toHaveCount(LARGE_RUN.shown)
  await expect(failed).toContainText(
    `Showing the first ${LARGE_RUN.shown} of ${LARGE_RUN.failing}, the most common errors first.`,
  )
  await expect(passed.getByRole('listitem').first()).toBeHidden()

  await passed.locator('summary').click()

  await expect(passed.getByRole('listitem')).toHaveCount(LARGE_RUN.shown)
  await expect(passed).toContainText(
    `Showing the first ${LARGE_RUN.shown} of ${passing.toLocaleString('en')}, in file order.`,
  )
})

test('a test page opens the run of each of its executions', async ({ page, seeded }) => {
  await page.goto(`${seeded.tests.regression.path}?execution=${seeded.trace.executionId}`)

  await page
    .locator('tr[aria-current="true"]')
    .getByRole('link', { name: /^[0-9a-f]{7}$/ })
    .click()

  await expect(page).toHaveURL(seeded.trace.runPath)
  await expect(
    page.getByRole('region', { name: /^Failed/ }).getByText(SEEDED_TITLES.regression),
  ).toBeVisible()
})

test('a run narrows to one outcome and to a word, and the address keeps both', async ({
  page,
  seeded,
}) => {
  await page.goto(seeded.runs.rescued.path)
  const outcomes = page.getByRole('group', { name: 'Outcome of the test' })
  const search = page.getByRole('searchbox', { name: 'Find a test or an error' })

  await outcomes.getByRole('link', { name: 'Flaky 2' }).click()
  await expect(page).toHaveURL(/\?show=flaky$/)
  await expect(page.getByRole('region', { name: /^Skipped/ })).toHaveCount(0)

  await search.fill('LOGS out')
  await expect(page).toHaveURL(/\?show=flaky&q=LOGS\+out$/)
  const flaky = page.getByRole('region', { name: /^Flaky 1$/ })
  await expect(flaky.getByRole('link', { name: RESCUED.flaky[1] })).toBeVisible()
  await expect(flaky.getByRole('link', { name: RESCUED.flaky[0] })).toHaveCount(0)
  await expect(search).toBeFocused()

  await page.reload()
  await expect(search).toHaveValue('LOGS out')
  await expect(flaky).toBeVisible()

  await search.fill('nothing has this name')
  await expect(page.getByText('No test of this run matches.')).toBeVisible()
  await page.getByRole('link', { name: 'Show every test' }).click()
  await expect(page).toHaveURL(seeded.runs.rescued.path)
  await expect(search).toHaveValue('')
  await expect(page.getByRole('region', { name: /^Skipped/ })).toBeVisible()
})

test('a word that is only in an error finds the tests that failed with it', async ({
  page,
  seeded,
}) => {
  await page.goto(`${seeded.runs.outage.path}?q=${encodeURIComponent('reading "total"')}`)
  const failed = page.getByRole('region', { name: /^Failed 1$/ })

  await expect(failed.getByRole('listitem')).toHaveCount(1)
  await expect(failed).toContainText(OUTAGE.ownError)
})

for (const query of ['show=nothing', 'show=flaky&show=failed', 'q=a&q=b']) {
  test(`a run shows all its tests when the address has ${query}`, async ({ page, seeded }) => {
    const answer = await page.goto(`${seeded.runs.rescued.path}?${query}`)

    expect(answer?.status()).toBe(200)
    await expect(page.getByRole('region', { name: /^Flaky 2$/ })).toBeVisible()
    await expect(page.getByRole('region', { name: /^Skipped 1$/ })).toBeVisible()
  })
}
