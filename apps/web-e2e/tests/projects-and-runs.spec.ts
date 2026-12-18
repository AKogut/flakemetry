import { expect, test } from '../support/fixtures'

test('the projects page lists the workspace and opens a project on its runs', async ({
  page,
  seeded,
}) => {
  await page.goto('/projects')

  await expect(page.getByRole('heading', { name: 'Projects', level: 1 })).toBeVisible()
  await expect(page.getByText('Acme Inc')).toBeVisible()
  await page.getByRole('link', { name: 'Acme Web' }).click()

  await expect(page).toHaveURL(`${seeded.project}/runs`)
  await expect(page.getByRole('heading', { name: 'Runs', level: 1 })).toBeVisible()
})

test('an address with an id that is not one leads to the projects or to a page not found', async ({
  page,
  seeded,
}) => {
  await page.goto('/projects/not-a-project/runs')
  await expect(page).toHaveURL(`${seeded.project}/runs`)

  const tests = `${seeded.project}/tests`
  const testPage = seeded.trace.path.split('/executions/')[0]
  for (const path of [
    `${seeded.project}/runs/not-a-run`,
    `${tests}/not-a-test`,
    `${testPage}/executions/not-an-execution`,
  ]) {
    const response = await page.goto(path)
    expect(response?.status(), path).toBe(404)
    await expect(page.getByText('This page could not be found.')).toBeVisible()
  }
})

test('the runs page shows each run with its status, commit and branch', async ({
  page,
  seeded,
}) => {
  await page.goto(`${seeded.project}/runs`)

  const runs = page.getByRole('table').getByRole('row')
  await expect(runs.first()).toContainText('Status')
  await expect(runs.filter({ hasText: 'passed' }).first()).toBeVisible()
  await expect(runs.filter({ hasText: 'failed' }).first()).toBeVisible()
  await expect(runs.filter({ hasText: /#1\d\d/ }).first()).toBeVisible()
})

test('a branch filters the runs to that branch and can be cleared', async ({ page, seeded }) => {
  await page.goto(`${seeded.project}/runs`)

  await page.getByRole('link', { name: 'main', exact: true }).first().click()

  await expect(page).toHaveURL(/branch=main$/)
  await expect(page.getByText('Filtered to main')).toBeVisible()
  const runs = page.getByRole('table')
  await expect(runs.getByRole('link', { name: 'main', exact: true }).first()).toBeVisible()
  await expect(runs.getByRole('link', { name: /^feat\// })).toHaveCount(0)

  await page.getByRole('link', { name: 'clear' }).click()
  await expect(page).toHaveURL(`${seeded.project}/runs`)
  await expect(runs.getByRole('link', { name: /^feat\// }).first()).toBeVisible()
})

test('older runs are a page away', async ({ page, seeded }) => {
  await page.goto(`${seeded.project}/runs`)
  const newest = await page.getByRole('row').nth(1).textContent()

  await page.getByRole('link', { name: 'Next page' }).click()

  await expect(page).toHaveURL(/cursor=/)
  await expect(page.getByRole('row').nth(1)).not.toHaveText(newest ?? '')
  await expect(page.getByRole('row').nth(1)).toBeVisible()
})
