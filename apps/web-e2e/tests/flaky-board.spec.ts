import { expect, test } from '../support/fixtures'

test('the flaky board ranks the flakiest test first and marks it quarantined', async ({
  page,
  seeded,
}) => {
  await page.goto(`${seeded.project}/flaky`)

  const ranked = page.getByRole('table').getByRole('row')
  await expect(ranked.nth(1)).toContainText(seeded.tests.quarantined.title)
  await expect(ranked.nth(1)).toContainText('0.86')
  await expect(ranked.nth(1)).toContainText('quarantined')
  await expect(ranked.nth(2)).toContainText(seeded.tests.flaky.title)
  await expect(ranked.nth(2)).toContainText('0.58')
  await expect(ranked.nth(2)).not.toContainText('quarantined')
})

test('the flaky board leaves out a test that has never flaked', async ({ page, seeded }) => {
  await page.goto(`${seeded.project}/flaky`)

  await expect(page.getByRole('link', { name: seeded.tests.quarantined.title })).toBeVisible()
  await expect(page.getByRole('link', { name: seeded.tests.stable.title })).toHaveCount(0)
})

test('the flaky board narrows to quarantine candidates', async ({ page, seeded }) => {
  await page.goto(`${seeded.project}/flaky`)
  await expect(page.getByRole('link', { name: 'All' })).toHaveAttribute('aria-current', 'page')

  await page.getByRole('link', { name: 'Quarantine candidates' }).click()

  await expect(page).toHaveURL(/filter=candidates$/)
  await expect(page.getByRole('link', { name: 'Quarantine candidates' })).toHaveAttribute(
    'aria-current',
    'page',
  )
  const ranked = page.getByRole('table').getByRole('row')
  await expect(ranked).toHaveCount(2)
  await expect(ranked.nth(1)).toContainText(seeded.tests.quarantined.title)
})

test('a test on the flaky board opens on its own page', async ({ page, seeded }) => {
  await page.goto(`${seeded.project}/flaky`)

  await page.getByRole('link', { name: seeded.tests.flaky.title }).click()

  await expect(page).toHaveURL(seeded.tests.flaky.path)
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(seeded.tests.flaky.title)
})

test('the flaky board sorts by a column, finds a test and keeps both in the address', async ({
  page,
  seeded,
}) => {
  await page.goto(`${seeded.project}/flaky`)
  const titles = page.getByRole('table').getByRole('row').getByRole('link', { name: / · / })
  const header = page.getByRole('columnheader', { name: /^Test/ })
  await expect(page.getByRole('columnheader', { name: /^Score/ })).toHaveAttribute(
    'aria-sort',
    'descending',
  )

  await header.getByRole('link').click()
  await expect(page).toHaveURL(/\?sort=test$/)
  await expect(header).toHaveAttribute('aria-sort', 'ascending')
  const upwards = await titles.allTextContents()
  await header.getByRole('link').click()
  await expect(header).toHaveAttribute('aria-sort', 'descending')
  expect(await titles.allTextContents()).toEqual([...upwards].reverse())

  await page
    .getByRole('searchbox', { name: 'Find a test, a file or an owner' })
    .fill(seeded.tests.flaky.title)
  await expect(page).toHaveURL(/sort=-test&q=|q=.*sort=-test/)
  await expect(titles).toHaveCount(1)
  await page.reload()
  await expect(titles).toHaveCount(1)
  await expect(header).toHaveAttribute('aria-sort', 'descending')
})

test('the flaky board shows the last tries of each test', async ({ page, seeded }) => {
  await page.goto(`${seeded.project}/flaky`)
  const row = page.getByRole('row').filter({ hasText: seeded.tests.quarantined.title })

  await expect(
    row.getByRole('img', { name: /^Last \d+ tries, oldest first: .*failed.*passed on a retry/ }),
  ).toBeVisible()
})
