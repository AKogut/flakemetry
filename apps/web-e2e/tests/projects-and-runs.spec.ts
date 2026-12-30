import { randomUUID } from 'node:crypto'

import { createPrismaClient } from '@flakemetry/db'

import { expect, test } from '../support/fixtures'
import { DATABASE_ERROR } from '../support/hard-names'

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

test('a status filters the runs, keeps the branch and has a page of its own', async ({
  page,
  seeded,
}) => {
  await page.goto(`${seeded.project}/runs?branch=main`)
  const statuses = page.getByRole('group', { name: 'Status of the run' })

  await statuses.getByRole('link', { name: 'Failed' }).click()

  await expect(page).toHaveURL(/\?branch=main&status=failed$/)
  await expect(page.getByText('Filtered to main')).toBeVisible()
  await expect(statuses.getByRole('link', { name: 'Failed' })).toHaveAttribute(
    'aria-current',
    'page',
  )
  const table = page.getByRole('table')
  await expect(table.getByRole('cell', { name: 'failed', exact: true }).first()).toBeVisible()
  await expect(table.getByRole('cell', { name: 'passed', exact: true })).toHaveCount(0)

  await statuses.getByRole('link', { name: 'Running' }).click()
  await expect(page.getByText('No running runs of main.')).toBeVisible()
  await page.getByRole('link', { name: 'Show every run' }).click()
  await expect(page).toHaveURL(`${seeded.project}/runs`)
})

test('a bar of the chart opens its run', async ({ page, seeded }) => {
  await page.goto(`${seeded.project}/runs`)
  const bars = page.getByRole('group', { name: /^Last \d+ runs, oldest first$/ }).getByRole('link')
  const newest = await page
    .getByRole('table')
    .getByRole('link', { name: /^[0-9a-f]{7}$/ })
    .first()
    .getAttribute('href')

  await expect(bars.last()).toHaveAccessibleName(/^(passed|failed), .+ on .+, \w{3} \d+, [\d:]+$/)
  await bars.last().focus()
  await page.keyboard.press('Enter')

  await expect(page).toHaveURL(newest ?? '')
})

for (const query of [
  'status=foo',
  'cursor=foo',
  'cursor=a&cursor=b',
  'branch=a&branch=b',
  'branch=%00',
]) {
  test(`the runs page shows the newest runs when the address has ${query}`, async ({
    page,
    seeded,
  }) => {
    const answer = await page.goto(`${seeded.project}/runs?${query}`)

    expect(answer?.status()).toBe(200)
    await expect(page.getByRole('row').nth(1)).toBeVisible()
    await expect(page.getByText('Filtered to')).toHaveCount(0)
  })
}

test('a branch without runs is named and does not read as an empty project', async ({
  page,
  seeded,
}) => {
  await page.goto(`${seeded.project}/runs?branch=never-ran`)

  await expect(page.getByText('No runs of never-ran.')).toBeVisible()
  await expect(page.getByText('No runs yet.')).toHaveCount(0)
  await page.getByRole('link', { name: 'clear' }).click()
  await expect(page.getByRole('row').nth(1)).toBeVisible()
})

test('older runs are a page away', async ({ page, seeded }) => {
  await page.goto(`${seeded.project}/runs`)
  const newest = await page.getByRole('row').nth(1).textContent()

  await page.getByRole('link', { name: 'Next page' }).click()

  await expect(page).toHaveURL(/cursor=/)
  await expect(page.getByRole('row').nth(1)).not.toHaveText(newest ?? '')
  await expect(page.getByRole('row').nth(1)).toBeVisible()
})

test('the runs page says that its numbers are attempts and names each of them', async ({
  page,
  seeded,
}) => {
  await page.goto(`${seeded.hard.path}/runs`)

  await expect(page.getByRole('columnheader', { name: 'Attempts', exact: true })).toBeVisible()
  await expect(
    page.getByRole('cell', {
      name: '123,456 passed 12,345 failed 2,345 flaky 34,567 skipped',
      exact: true,
    }),
  ).toBeVisible()

  await page.setViewportSize({ width: 390, height: 844 })
  const cell = page.locator('td[data-label="Attempts"]').first()
  expect(await cell.evaluate((element) => getComputedStyle(element, '::before').content)).toContain(
    'Attempts',
  )
})

test('a reader of a public project sees that a run is missing, but not the error', async ({
  page,
  browser,
  baseURL,
  seeded,
}) => {
  const visitor = await browser.newContext({ baseURL, storageState: { cookies: [], origins: [] } })
  const signedOut = await visitor.newPage()

  for (const reader of [page, signedOut]) {
    await reader.goto(`${seeded.hard.path}/runs`)
    await expect(reader.getByText('1 run could not be processed')).toBeVisible()
    await expect(reader.getByText('hard-names-job')).toBeVisible()
    await expect(
      reader.getByText('Owners and admins of the project see the reason here.'),
    ).toBeVisible()
    await expect(reader.getByText('could not be assembled')).toBeVisible()
    expect(await reader.content()).not.toContain(DATABASE_ERROR)
  }
  await visitor.close()
})

test('only an owner or admin sees why a run could not be processed', async ({
  page,
  memberPage,
  viewerPage,
  seeded,
}) => {
  const idempotencyKey = `browser-tests-${randomUUID()}`
  const lastError = `Invalid invocation:\n\n\n${idempotencyKey} hit a limit`
  const prisma = createPrismaClient()
  const projectId = seeded.project.split('/').at(-1) ?? ''
  const { orgId } = await prisma.project.findUniqueOrThrow({
    where: { id: projectId },
    select: { orgId: true },
  })
  await prisma.ingestionJob.create({
    data: { orgId, projectId, idempotencyKey, status: 'dead', attempts: 5, lastError },
  })

  try {
    const address = `${seeded.project}/runs`
    await page.goto(address)
    await expect(page.getByRole('listitem').filter({ hasText: idempotencyKey })).toContainText(
      `Invalid invocation: ${idempotencyKey} hit a limit`,
    )

    for (const readOnly of [memberPage, viewerPage]) {
      await readOnly.goto(address)
      await expect(
        readOnly.getByRole('listitem').filter({ hasText: idempotencyKey }),
      ).toContainText('5 attempts')
      expect(await readOnly.content()).not.toContain('hit a limit')
    }
  } finally {
    await prisma.ingestionJob.deleteMany({ where: { projectId, idempotencyKey } })
    await prisma.$disconnect()
  }
})
