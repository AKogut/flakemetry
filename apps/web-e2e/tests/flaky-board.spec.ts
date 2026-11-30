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
