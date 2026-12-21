import { expect, test } from '../support/fixtures'

test('cost puts the price of retries on the test that needed them', async ({ page, seeded }) => {
  await page.goto(`${seeded.project}/cost`)

  await expect(page.getByRole('heading', { name: 'Cost of flakiness', level: 1 })).toBeVisible()
  await expect(page.getByRole('link', { name: '30d' })).toHaveAttribute('aria-current', 'page')
  const offenders = page.getByRole('table').getByRole('row')
  await expect(offenders.nth(1)).toContainText(seeded.tests.quarantined.title)
  await expect(offenders.filter({ hasText: seeded.tests.stable.title })).toHaveCount(0)
  await expect(page.getByText('1 test no longer blocking')).toBeVisible()
})

test('cost says which rates it used and where to change them', async ({ page, seeded }) => {
  await page.goto(`${seeded.project}/cost`)
  const explanation = page.getByText('How this is worked out.').locator('..')
  await expect(explanation).toContainText('$0.008 per CI minute')
  await expect(explanation).toContainText('$75.00 per developer hour')

  await page.getByRole('link', { name: 'Change them in policy' }).click()

  await expect(page).toHaveURL(`${seeded.project}/settings/policy`)
  await expect(page.getByLabel('CI cost per minute')).toBeVisible()
})

test('cost switches to a shorter window', async ({ page, seeded }) => {
  await page.goto(`${seeded.project}/cost`)

  await page.getByRole('link', { name: '7d' }).click()

  await expect(page).toHaveURL(/days=7$/)
  await expect(page.getByText('over the last 7 days')).toBeVisible()
  await expect(page.getByRole('link', { name: '7d' })).toHaveAttribute('aria-current', 'page')
})

test('cost does not round a short retry down to no time', async ({ page, seeded }) => {
  await page.goto(`${seeded.hard.path}/cost`)

  const offenders = page.getByRole('table').getByRole('row').filter({ hasText: 'test_login' })
  await expect(offenders).toHaveCount(2)
  await expect(offenders.first().getByRole('cell', { name: '<1 min', exact: true })).toBeVisible()
})
